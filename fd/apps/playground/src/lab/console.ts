/**
 * The standalone console's endpoints (not used by the website): the scenario catalogue and runs,
 * the coverage sweep, the investor-app conformance pack, the judge's report, and the console page.
 * The lab depends on the workbench core, never the reverse.
 */
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { judge, reportHtml, reportJson } from "@ondc-fd/fd-judge";
import type { PackCheck, ScenarioOutcome } from "@ondc-fd/fd-judge";
import type { Route, RouteTable } from "@ondc-fd/fd-routes";
import { coverageCounts, loadCatalogue, playable, runInvestorAppChecks, runScenarios, runSweep } from "@ondc-fd/fd-scenarios";
import type { ControlRouter } from "../http/control.ts";
import { isLoopback } from "../http/util.ts";
import type { PlaygroundParts } from "./scenarios.ts";
import { scenarioTarget } from "./scenarios.ts";

const UI = fileURLToPath(new URL("./console.html", import.meta.url));

export interface ConsoleParts {
  routes: RouteTable;
  parts: () => PlaygroundParts;
  insecureTls: boolean;
}

/** The console's control endpoints. Keeps the last scenario run and pack run per participant, for its report. */
export function consoleRouter(c: ConsoleParts): ControlRouter {
  const scenarioRuns = new Map<string, ScenarioOutcome[]>();
  const packRuns = new Map<string, PackCheck[]>();
  const routes: Route[] = c.routes.routes;

  return async ({ res, method, sub, url, body, reply }) => {
    if (method === "GET" && sub === "/scenarios") {
      reply(200, { coverage: coverageCounts(), playable: playable(), scenarios: loadCatalogue() });
      return true;
    }
    if (method === "POST" && sub === "/scenarios/run") {
      // {"numbers": [17, 34], "to": "<issuer subscriber_id>", "knownPan": "<PAN it holds>"}; all optional (default: every playable scenario, the playground's own issuer).
      const b = await body();
      const numbers = Array.isArray(b["numbers"]) ? (b["numbers"] as unknown[]).map(Number) : undefined;
      const p = c.parts();
      try {
        const target = scenarioTarget(p, typeof b["to"] === "string" ? (b["to"] as string) : undefined);
        // A participant issuer names a PAN it holds a relationship for, for scenario 2.
        if (typeof b["knownPan"] === "string" && target.issuer.subscriberId !== p.identities.DEPOSIT_ISSUER.subscriberId) target.knownPan = b["knownPan"] as string;
        const results = await runScenarios(target, numbers);
        scenarioRuns.set(target.issuer.subscriberId, results);
        reply(200, { issuer: target.issuer, results });
      } catch (e) {
        reply(400, { error: (e as Error).message });
      }
      return true;
    }
    if (method === "POST" && sub === "/sweep") {
      // {"to": "<issuer subscriber_id>", "groups"?: [...], "pan"?: "..."}: this playground's investor app sends the
      // coverage journey (every request of the groups) to that issuer. How a pretend investor app drives its own
      // requests during a certification run at another workbench.
      const b = await body();
      if (typeof b["to"] !== "string" || !b["to"]) return (reply(400, { error: 'send {"to": "<issuer subscriber_id>"}' }), true);
      const known = [...new Set(routes.map((r) => r.actionGroup))].sort();
      const groups = Array.isArray(b["groups"]) ? (b["groups"] as unknown[]).map(String) : known.filter((g) => g !== "DISCOVERY");
      if (groups.some((g) => !known.includes(g))) return (reply(400, { error: `groups must be some of ${known.join(", ")}` }), true);
      try {
        const p = { ...c.parts() };
        delete p.knownPan; // the sweep takes its PAN from the body ("pan"), never the worked one
        const target = scenarioTarget(p, b["to"] as string);
        const steps = await runSweep(target, { groups, etb: true, ...(typeof b["pan"] === "string" ? { pan: b["pan"] as string } : {}) });
        reply(200, { issuer: target.issuer, groups, steps });
      } catch (e) {
        reply(400, { error: (e as Error).message });
      }
      return true;
    }
    if (method === "POST" && sub === "/investor-app/run") {
      // {"to": "<investor app subscriber_id>"}: the workbench, as issuer, sends webhooks to it. Default: the playground's own investor app.
      const b = await body();
      const p = c.parts();
      const own = p.identities.INVESTOR_APP;
      let app = { subscriberId: own.subscriberId, uri: own.uri };
      if (typeof b["to"] === "string" && b["to"] !== own.subscriberId) {
        const found = p.participants().find((x) => x.subscriber_id === b["to"]);
        if (!found) return (reply(400, { error: `no registered participant ${String(b["to"])}` }), true);
        if (found.role !== "INVESTOR_APP") return (reply(400, { error: `${String(b["to"])} is registered as ${found.role}; the pack runs against an investor app` }), true);
        app = { subscriberId: found.subscriber_id, uri: found.subscriber_url! };
      }
      const results = await runInvestorAppChecks({ edge: p.edge, evidence: p.evidence, simulator: p.simulator, codes: p.codes, app, insecureTls: c.insecureTls });
      packRuns.set(app.subscriberId, results);
      reply(200, { investorApp: app, results });
      return true;
    }
    if (method === "GET" && (sub === "/report" || sub === "/report.html")) {
      // ?participant=<subscriber_id>[&since=<seq>]: the judge's verdict on what that participant exchanged with the workbench.
      const p = c.parts();
      const participant = url.searchParams.get("participant") ?? "";
      const own = Object.values(p.identities).find((i) => i.subscriberId === participant);
      const registered = p.participants().find((x) => x.subscriber_id === participant);
      const role = own ? (own.role === "INVESTOR_APP" ? "INVESTOR_APP" : "DEPOSIT_ISSUER") : registered?.role;
      if (!role) return (reply(400, { error: `name a registered participant: ?participant=<subscriber_id> (${participant || "none given"} is not one)` }), true);
      const exchanges = p.evidence.since(Number(url.searchParams.get("since") ?? 0));
      const scenarios = scenarioRuns.get(participant);
      const investorAppChecks = packRuns.get(participant);
      const asked = url.searchParams.get("groups");
      const actionGroups = asked ? asked.split(",").map((g) => g.trim()).filter(Boolean) : registered?.actionGroups;
      const verdict = judge({ exchanges, participant, role, routes, ...(actionGroups ? { actionGroups } : {}), ...(scenarios ? { scenarios } : {}), ...(investorAppChecks ? { investorAppChecks } : {}) });
      const input = { verdict, exchanges, ...(scenarios ? { scenarios } : {}), specVersion: c.routes.spec.version };
      if (sub === "/report.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(reportHtml(input));
        return true;
      }
      reply(200, reportJson(input));
      return true;
    }
    return false;
  };
}

/** The console page at `/`. The control token is embedded only for a browser on this machine; anyone else types it in. */
export function consolePage(req: IncomingMessage, res: ServerResponse, controlToken: string): void {
  const html = readFileSync(UI, "utf8").replace("__FD_CONTROL_TOKEN__", isLoopback(req) ? controlToken : "");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(html);
}
