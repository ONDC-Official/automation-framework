/**
 * The workbench's certification endpoints: runs (start, play, finish, stop), the plan, and the
 * Network Admin's decision, verification, appeals and go-live (fd-certification).
 *
 *   control (token):  GET  /control/certification/plan?participant=…
 *                     POST /control/runs {participant, play?, knownPan?, finish?}
 *                     GET  /control/runs[?participant=…]   GET /control/runs/:id
 *                     POST /control/runs/:id/play {scenarios?, pack?, sweep?, knownPan?}
 *                     POST /control/runs/:id/finish        DELETE /control/runs/:id
 *                     GET  /control/runs/:id/report        {html}: the judge's report on a finished run, masked
 *                     POST /cert/issue {participant, runs, waivers?}
 *                     POST /cert/:id/appeals {reason, by}
 *                     POST /cert/:id/appeals/:appealId/resolve {decision, by, note}
 *   public:           GET  /cert/key   GET /cert/:id   GET /cert/:id/verify   GET /golive/:subscriberId
 *
 * What a run plays, by the participant's role:
 *   DEPOSIT_ISSUER  scenarios: the plan's required ones; sweep: the coverage journey over the
 *                   declared groups. The workbench is the investor app.
 *   INVESTOR_APP    pack: IA-1..IA-7 on the plan's webhook; sweep: each webhook the app must
 *                   receive. The app's own requests are its tester's to make during the run.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Evidence, Exchange, FdTransport, JsonObject } from "@ondc-fd/fd-transport";
import type { Certification, Waiver } from "@ondc-fd/fd-certification";
import { CertificationError } from "@ondc-fd/fd-certification";
import { judge, maskExchange, reportHtml } from "@ondc-fd/fd-judge";
import type { Route } from "@ondc-fd/fd-routes";
import { runInvestorAppChecks, runScenarios, runSweep, runWebhookSweep } from "@ondc-fd/fd-scenarios";
import type { Simulator } from "@ondc-fd/fd-issuer-model";
import type { WorkbenchParts } from "../workbench-parts.ts";
import { runTarget } from "../workbench-parts.ts";

export interface CertificationContext {
  certification: Certification;
  parts: () => WorkbenchParts;
  edge: () => FdTransport;
  evidence: Evidence;
  simulator: Simulator;
  routes: Route[];
  insecureTls: boolean;
  dir: string;
}

type Reply = (status: number, body: unknown) => void;
type Play = { scenarios?: boolean | number[]; pack?: boolean; sweep?: boolean; knownPan?: string };

/** Handles `method path`; false when the path is not a certification one. */
export async function certificationRoute(ctx: CertificationContext, method: string, path: string, url: URL, authorized: boolean, body: () => Promise<JsonObject>, reply: Reply): Promise<boolean> {
  const c = ctx.certification;
  const guard = () => {
    if (!authorized) throw new CertificationError("this needs the workbench's control token (the Network Admin's)", 401);
  };
  const handle = async (fn: () => unknown | Promise<unknown>) => {
    try {
      reply(200, await fn());
    } catch (e) {
      reply(e instanceof CertificationError ? e.status : 400, { error: (e as Error).message });
    }
  };
  let m: RegExpExecArray | null;

  // ── public ──
  if (method === "GET" && path === "/cert/key") return void reply(200, { keyId: c.key.keyId, algorithm: "ed25519", publicKey: c.key.publicKey, signs: "RFC 8785 JCS of the certificate without its signature" }), true;
  if (method === "GET" && (m = /^\/golive\/([^/]+)$/.exec(path))) return void (await handle(() => c.goLive(decodeURIComponent(m![1]!)))), true;
  if (method === "GET" && (m = /^\/cert\/([A-Z0-9-]+)\/verify$/.exec(path))) return void (await handle(() => c.verify(m![1]!))), true;
  if (method === "GET" && (m = /^\/cert\/([A-Z0-9-]+)$/.exec(path)) && m[1] !== "key") {
    return void (await handle(() => {
      const v = c.verify(m![1]!);
      return { certificate: v.certificate, appeals: v.appeals };
    })), true;
  }

  // ── the Network Admin's ──
  if (method === "POST" && path === "/cert/issue") {
    return void (await handle(async () => {
      guard();
      const b = await body();
      const runs = Array.isArray(b["runs"]) ? (b["runs"] as unknown[]).map(String) : [];
      const waivers = Array.isArray(b["waivers"]) ? (b["waivers"] as unknown as Waiver[]) : [];
      return c.issue(String(b["participant"] ?? ""), runs, waivers);
    })), true;
  }
  if (method === "POST" && (m = /^\/cert\/([A-Z0-9-]+)\/appeals$/.exec(path))) {
    return void (await handle(async () => {
      guard();
      const b = await body();
      return c.appeal(m![1]!, { reason: String(b["reason"] ?? ""), by: String(b["by"] ?? "") });
    })), true;
  }
  if (method === "POST" && (m = /^\/cert\/([A-Z0-9-]+)\/appeals\/([A-Z0-9-]+)\/resolve$/.exec(path))) {
    return void (await handle(async () => {
      guard();
      const b = await body();
      return c.resolveAppeal(m![1]!, m![2]!, { decision: b["decision"] as "UPHELD" | "DISMISSED", by: String(b["by"] ?? ""), note: String(b["note"] ?? "") });
    })), true;
  }

  if (!path.startsWith("/control/runs") && path !== "/control/certification/plan") return false;
  // Everything under /control is already token-checked by the caller.
  if (method === "GET" && path === "/control/certification/plan") return void (await handle(() => c.plan(url.searchParams.get("participant") ?? ""))), true;
  if (method === "GET" && path === "/control/runs") {
    const session = url.searchParams.get("sessionId");
    return void (await handle(() => c.runs.list(url.searchParams.get("participant") ?? undefined).filter((r) => !session || r.sessionId === session))), true;
  }
  if (method === "POST" && path === "/control/runs") {
    return void (await handle(async () => {
      const b = await body();
      const participant = String(b["participant"] ?? "");
      const run = c.startRun(participant, ctx.evidence.since(0).at(-1)?.seq ?? 0, typeof b["sessionId"] === "string" ? b["sessionId"] : undefined);
      if (isPlay(b["play"])) await play(ctx, run.runId, participant, { ...(b["play"] as Play), ...(typeof b["knownPan"] === "string" ? { knownPan: b["knownPan"] } : {}) });
      return b["finish"] === true ? finish(ctx, run.runId) : c.runs.get(run.runId);
    })), true;
  }
  if ((m = /^\/control\/runs\/([A-Z0-9-]+)(\/play|\/finish|\/report)?$/.exec(path))) {
    const runId = m[1]!;
    const action = m[2];
    if (method === "GET" && action === "/report") {
      const run = c.runs.get(runId);
      if (!run) return void reply(404, { error: `no run ${runId}` }), true;
      if (!run.verdict) return void reply(409, { error: `run ${runId} is ${run.status}: finish it first` }), true;
      // The run's own masked evidence, as kept when it finished.
      const exchanges = run.evidenceFile && existsSync(run.evidenceFile) ? readFileSync(run.evidenceFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Exchange) : [];
      return void reply(200, { html: reportHtml({ verdict: run.verdict, exchanges, ...(run.scenarios ? { scenarios: run.scenarios } : {}), title: `FD conformance report: ${run.participant}, ${runId}` }) }), true;
    }
    if (method === "GET" && !action) return void (await handle(() => c.runs.get(runId) ?? notFound(runId))), true;
    if (method === "DELETE" && !action) return void (await handle(() => c.stopRun(runId))), true;
    if (method === "POST" && action === "/play") {
      return void (await handle(async () => {
        const run = c.runs.get(runId) ?? notFound(runId);
        const b = await body();
        await play(ctx, runId, run.participant, b as Play);
        return c.runs.get(runId);
      })), true;
    }
    if (method === "POST" && action === "/finish") return void (await handle(() => finish(ctx, runId))), true;
  }
  return false;
}

const isPlay = (v: unknown): v is Play => v !== null && typeof v === "object" && !Array.isArray(v);
const notFound = (runId: string): never => {
  throw new CertificationError(`no run ${runId}`, 404);
};

/** Plays what is asked in the run, for the participant's role. */
async function play(ctx: CertificationContext, runId: string, participant: string, p: Play): Promise<void> {
  const c = ctx.certification;
  const run = c.runs.get(runId) ?? notFound(runId);
  if (run.status !== "RUNNING") throw new CertificationError(`run ${runId} is ${run.status}`, 409);
  const plan = c.plan(participant);
  const decl = ctx.parts();
  const registered = decl.participants().find((x) => x.subscriber_id === participant)!;
  const declaration = registered.declaration!;
  if (run.role === "DEPOSIT_ISSUER") {
    if (p.pack) throw new CertificationError("the investor-app pack runs against an investor app; this participant is an issuer");
    const target = runTarget(decl, participant);
    if (p.knownPan) target.knownPan = p.knownPan;
    if (p.scenarios) {
      const planned = plan.items.filter((i) => i.kind === "scenario" && i.requirement === "required").map((i) => Number(i.id.slice("scenario:".length)));
      const numbers = Array.isArray(p.scenarios) ? p.scenarios.map(Number) : planned;
      c.record(runId, { scenarios: await runScenarios(target, numbers) });
    }
    if (p.sweep) {
      const etb = (declaration.capabilities as JsonObject | undefined)?.["etbCheckSupported"] === true;
      c.record(runId, { sweep: await runSweep(target, { groups: plan.actionGroups, etb, ...(p.knownPan ? { pan: p.knownPan } : {}) }) });
    }
  } else {
    if (p.scenarios) throw new CertificationError("certification scenarios run against an issuer; this participant is an investor app");
    const app = { subscriberId: participant, uri: registered.subscriber_url! };
    const target = { edge: ctx.edge(), evidence: ctx.evidence, simulator: ctx.simulator, codes: decl.codes, app, insecureTls: ctx.insecureTls };
    if (p.pack) {
      if (!plan.packWebhook) throw new CertificationError("the app is required to receive no webhook the pack can send, so the pack cannot run");
      c.record(runId, { pack: await runInvestorAppChecks({ ...target, webhook: plan.packWebhook }) });
    }
    if (p.sweep) {
      const webhooks = plan.items.filter((i) => i.kind === "action" && i.requirement === "required").map((i) => i.id.slice("action:".length)).filter((a) => ctx.routes.find((r) => r.action === a)?.kind === "webhook" && ctx.routes.find((r) => r.action === a)?.receiver === "INVESTOR_APP");
      c.record(runId, { sweep: await runWebhookSweep(target, webhooks) });
    }
  }
}

/** Judges the run's window, writes its masked evidence, and closes it. */
function finish(ctx: CertificationContext, runId: string) {
  const c = ctx.certification;
  const run = c.runs.get(runId) ?? notFound(runId);
  if (run.status !== "RUNNING") throw new CertificationError(`run ${runId} is ${run.status}`, 409);
  const exchanges = ctx.evidence.since(run.fromSeq);
  // The in-memory log is bounded: a window it no longer holds in full cannot be judged.
  if (exchanges.length > 0 && exchanges[0]!.seq !== run.fromSeq + 1) throw new CertificationError(`run ${runId}: the evidence log no longer holds the start of the run; stop it and start a shorter one`, 409);
  const toSeq = exchanges.at(-1)?.seq ?? run.fromSeq;
  const plan = c.plan(run.participant);
  const verdict = judge({ exchanges, participant: run.participant, role: run.role, routes: ctx.routes, actionGroups: plan.actionGroups, ...(run.scenarios ? { scenarios: run.scenarios } : {}), ...(run.pack ? { investorAppChecks: run.pack } : {}) });
  const evidenceFile = join(ctx.dir, "runs", `${runId}.evidence.jsonl`);
  const mine = exchanges.filter((e) => e.counterparty === run.participant);
  appendFileSync(evidenceFile, mine.map((e) => JSON.stringify(maskExchange(e))).join("\n") + (mine.length ? "\n" : ""));
  return c.finishRun(runId, { toSeq, verdict, exchanges: mine.length, evidenceFile });
}
