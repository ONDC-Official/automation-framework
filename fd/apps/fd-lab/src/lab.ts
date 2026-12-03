/**
 * fd-lab's routes, plugged into a running workbench (`startWorkbench({ extensions: [labExtension()] })`).
 * None of them is on the website's path; they are for developing and checking FD by hand:
 *
 *   GET  /                          the console (console/console.html): the workbench, register an app, send by hand, live exchanges
 *   GET  /control/actions           every action, with its route and templates
 *   GET  /control/compose/<action>  a body the workbench would send for <action>
 *   POST /control/send              {action, to, params?, body?}: the workbench sends <action> to a registered participant
 *   GET  /control/exchanges         the exchange log (?since=<seq>); GET /control/events, the same live (Server-Sent Events)
 *   GET  /control/scenarios         the 60 certification scenarios, and which play
 *   POST /control/scenarios/run     {numbers?, to?, knownPan?}: play them against an issuer (default: the workbench's own)
 *   POST /control/sweep             {to, groups?, pan?}: the workbench's investor app sends the coverage journey to an issuer
 *   POST /control/investor-app/run  {to?}: the investor-app pack (IA-1..IA-7) against an investor app
 *   GET  /control/report[.html]     ?participant=<id>[&since=][&groups=]: fd-judge's verdict on that participant
 *   GET|POST /control/clock         the issuer's business clock: {"advance": "PT46M"}, {"advanceMs": n}, {"reset": true}
 *
 * Every /control/* call here has already passed the workbench's control-token check.
 */
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { fileURLToPath } from "node:url";
import type { Exchange, JsonObject } from "@ondc-fd/fd-transport";
import { TestClock } from "@ondc-fd/fd-issuer-model";
import { istTimestamp } from "@ondc-fd/fd-signing";
import { coverageCounts, loadCatalogue, playable, runInvestorAppChecks, runScenarios, runSweep } from "@ondc-fd/fd-scenarios";
import { judge, reportHtml, reportJson } from "@ondc-fd/fd-judge";
import type { PackCheck, ScenarioOutcome } from "@ondc-fd/fd-judge";
import type { ControlCall, Workbench, WorkbenchExtension } from "@ondc-fd/workbench";
import { runTarget } from "@ondc-fd/workbench";

const UI = fileURLToPath(new URL("./console/console.html", import.meta.url));

const isLoopback = (req: IncomingMessage) => {
  const a = req.socket.remoteAddress ?? "";
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
};

/** fd-lab, as a workbench extension. Each one keeps its own last scenario and pack runs, for the report. */
export function labExtension(): WorkbenchExtension {
  /** The last scenario run against each issuer, for its report. */
  const scenarioRuns = new Map<string, ScenarioOutcome[]>();
  /** The last investor-app conformance pack run against each investor app, for its report. */
  const packRuns = new Map<string, PackCheck[]>();

  return {
    page(req, res, wb) {
      // The control token is embedded only for a browser on this machine; anyone else types it in.
      const html = readFileSync(UI, "utf8").replace("__FD_CONTROL_TOKEN__", isLoopback(req) ? wb.controlToken : "");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(html);
      return true;
    },
    control: (call, wb) => route(call, wb, scenarioRuns, packRuns),
  };
}

async function route(c: ControlCall, wb: Workbench, scenarioRuns: Map<string, ScenarioOutcome[]>, packRuns: Map<string, PackCheck[]>): Promise<boolean> {
  const { method, sub, url, reply } = c;
  const parts = wb.parts();
  const participants = () => parts.participants();

  if (method === "GET" && sub === "/actions") {
    reply(
      200,
      wb.routes.routes.map((r) => ({
        action: r.action,
        kind: r.kind,
        method: r.method,
        path: r.path,
        mode: r.mode,
        sender: r.sender,
        receiver: r.receiver,
        pathParams: r.pathParams,
        request: wb.templates.templates[r.action]?.request?.source ?? null,
        response: wb.templates.templates[r.action]?.response?.source ?? null,
      })),
    );
    return true;
  }
  const compose = /^\/compose\/([a-z0-9_]+)$/.exec(sub);
  if (compose && method === "GET") {
    try {
      reply(200, wb.simulator.compose(compose[1]!));
    } catch (e) {
      reply(404, { error: (e as Error).message });
    }
    return true;
  }
  if (method === "POST" && sub === "/send") {
    const b = await c.body();
    const action = String(b["action"] ?? "");
    let r;
    try {
      r = wb.edge.route(action);
    } catch {
      reply(400, { error: `no action ${action}` });
      return true;
    }
    const fail = (error: string) => (reply(400, { error }), true);
    if (r.sender === "INDEX" || !wb.identities[r.sender]) return fail(`the workbench cannot send ${action}`);
    const to = participants().find((p) => p.subscriber_id === b["to"]);
    if (!to) return fail(`no registered participant ${String(b["to"])}`);
    if (to.role !== r.receiver) return fail(`${action} goes to a ${r.receiver}; ${to.subscriber_id} is registered as ${to.role}`);
    const params = (b["params"] as Record<string, string> | undefined) ?? {};
    const missing = r.pathParams.filter((p) => !params[p]);
    if (missing.length > 0) return fail(`path parameters needed: ${missing.join(", ")}`);
    if (r.kind === "callback") return fail(`${action} is a callback; the workbench sends it in reply to a request`);
    const body = r.method === "POST" ? ((b["body"] as JsonObject | undefined) ?? wb.simulator.compose(action, params)) : {};
    const exchange: Exchange = await wb.edge.send(r.sender, { action, toUri: to.subscriber_url!, toSubscriberId: to.subscriber_id, body, params });
    reply(200, exchange);
    return true;
  }
  if (method === "GET" && sub === "/scenarios") {
    reply(200, { coverage: coverageCounts(), playable: playable(), scenarios: loadCatalogue() });
    return true;
  }
  if (method === "POST" && sub === "/scenarios/run") {
    // {"numbers": [17, 34], "to": "<issuer subscriber_id>", "knownPan": "<PAN it holds>"}; all optional (default: every playable scenario, the workbench's own issuer).
    const b = await c.body();
    const numbers = Array.isArray(b["numbers"]) ? (b["numbers"] as unknown[]).map(Number) : undefined;
    try {
      const target = runTarget(parts, typeof b["to"] === "string" ? (b["to"] as string) : undefined);
      // A participant issuer names a PAN it holds a relationship for, for scenario 2.
      if (typeof b["knownPan"] === "string" && target.issuer.subscriberId !== wb.identities.DEPOSIT_ISSUER.subscriberId) target.knownPan = b["knownPan"] as string;
      const results = await runScenarios(target, numbers);
      scenarioRuns.set(target.issuer.subscriberId, results);
      reply(200, { issuer: target.issuer, results });
    } catch (e) {
      reply(400, { error: (e as Error).message });
    }
    return true;
  }
  if (method === "POST" && sub === "/sweep") {
    // {"to": "<issuer subscriber_id>", "groups"?: [...], "pan"?: "..."}: this workbench's investor app sends the
    // coverage journey (every request of the groups) to that issuer. How a pretend investor app drives its own
    // requests during a certification run at another workbench.
    const b = await c.body();
    if (typeof b["to"] !== "string" || !b["to"]) {
      reply(400, { error: 'send {"to": "<issuer subscriber_id>"}' });
      return true;
    }
    const known = [...new Set(wb.routes.routes.map((r) => r.actionGroup))].sort();
    const groups = Array.isArray(b["groups"]) ? (b["groups"] as unknown[]).map(String) : known.filter((g) => g !== "DISCOVERY");
    if (groups.some((g) => !known.includes(g))) {
      reply(400, { error: `groups must be some of ${known.join(", ")}` });
      return true;
    }
    try {
      const { knownPan: _ignored, ...withoutPan } = parts;
      const target = runTarget(withoutPan, b["to"] as string);
      const steps = await runSweep(target, { groups, etb: true, ...(typeof b["pan"] === "string" ? { pan: b["pan"] as string } : {}) });
      reply(200, { issuer: target.issuer, groups, steps });
    } catch (e) {
      reply(400, { error: (e as Error).message });
    }
    return true;
  }
  if (method === "POST" && sub === "/investor-app/run") {
    // {"to": "<investor app subscriber_id>"}: the workbench, as issuer, sends webhooks to it. Default: the workbench's own investor app.
    const b = await c.body();
    const own = wb.identities.INVESTOR_APP;
    let app = { subscriberId: own.subscriberId, uri: own.uri };
    if (typeof b["to"] === "string" && b["to"] !== own.subscriberId) {
      const found = participants().find((x) => x.subscriber_id === b["to"]);
      if (!found) {
        reply(400, { error: `no registered participant ${String(b["to"])}` });
        return true;
      }
      if (found.role !== "INVESTOR_APP") {
        reply(400, { error: `${String(b["to"])} is registered as ${found.role}; the pack runs against an investor app` });
        return true;
      }
      app = { subscriberId: found.subscriber_id, uri: found.subscriber_url! };
    }
    const results = await runInvestorAppChecks({ edge: wb.edge, evidence: wb.evidence, simulator: wb.simulator, codes: parts.codes, app, insecureTls: true });
    packRuns.set(app.subscriberId, results);
    reply(200, { investorApp: app, results });
    return true;
  }
  if (method === "GET" && (sub === "/report" || sub === "/report.html")) {
    // ?participant=<subscriber_id>[&since=<seq>]: the judge's verdict on what that participant exchanged with the workbench.
    const participant = url.searchParams.get("participant") ?? "";
    const own = Object.values(wb.identities).find((i) => i.subscriberId === participant);
    const registered = participants().find((x) => x.subscriber_id === participant);
    const role = own ? (own.role === "INVESTOR_APP" ? "INVESTOR_APP" : "DEPOSIT_ISSUER") : registered?.role;
    if (!role) {
      reply(400, { error: `name a registered participant: ?participant=<subscriber_id> (${participant || "none given"} is not one)` });
      return true;
    }
    const since = Number(url.searchParams.get("since") ?? 0);
    const exchanges = wb.evidence.since(since);
    const scenarios = scenarioRuns.get(participant);
    const investorAppChecks = packRuns.get(participant);
    const asked = url.searchParams.get("groups");
    const actionGroups = asked ? asked.split(",").map((g) => g.trim()).filter(Boolean) : registered?.actionGroups;
    const verdict = judge({ exchanges, participant, role, routes: wb.routes.routes, ...(actionGroups ? { actionGroups } : {}), ...(scenarios ? { scenarios } : {}), ...(investorAppChecks ? { investorAppChecks } : {}) });
    const input = { verdict, exchanges, ...(scenarios ? { scenarios } : {}), specVersion: wb.routes.spec.version };
    if (sub === "/report.html") {
      c.res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      c.res.end(reportHtml(input));
      return true;
    }
    reply(200, reportJson(input));
    return true;
  }
  if (sub === "/clock" && (method === "GET" || method === "POST")) {
    // The issuer's business clock. POST {"advance": "PT46M"} or {"advanceMs": n} moves it on; {"reset": true} returns to real time.
    if (method === "POST") {
      const b = await c.body();
      try {
        if (b["reset"] === true) wb.clock.reset();
        else if (typeof b["advance"] === "string") wb.clock.advance(TestClock.durationMs(b["advance"] as string));
        else if (typeof b["advanceMs"] === "number") wb.clock.advance(b["advanceMs"] as number);
        else {
          reply(400, { error: 'send {"advance": "PT46M"}, {"advanceMs": 2760000} or {"reset": true}' });
          return true;
        }
      } catch (e) {
        reply(400, { error: (e as Error).message });
        return true;
      }
    }
    reply(200, { now: istTimestamp(wb.clock.now()), offsetMs: wb.clock.offset });
    return true;
  }
  if (method === "GET" && sub === "/exchanges") {
    reply(200, wb.evidence.since(Number(url.searchParams.get("since") ?? 0)));
    return true;
  }
  if (method === "GET" && sub === "/events") {
    c.res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    c.res.write(": connected\n\n");
    const off = wb.evidence.onRecord((e) => c.res.write(`data: ${JSON.stringify(e)}\n\n`));
    c.req.on("close", off);
    return true;
  }
  return false;
}
