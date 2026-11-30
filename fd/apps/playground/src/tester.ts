/**
 * The test participant's runs: it plays the participant under test in one of FD's flows (the FD
 * build's flows, as the website runs them), against the FD workbench.
 *
 *   as investor app   it sends the flow's BAP-owned steps to the workbench issuer, starting with
 *                     the first (the request the website's flow is waiting for).
 *   as issuer         it waits for the workbench investor app's first request, then answers as
 *                     the issuer does and sends the webhooks the flow names when it reaches them.
 *
 * Where a run stands is worked out from its own message log with the workbench's mapper (the
 * mock service's rules), seen from the participant's side: a step it owns that is next is
 * LISTENING. In auto mode it sends each of its steps as soon as it is next; otherwise one step
 * per `sendNext`.
 */
import { randomUUID } from "node:crypto";
import type { Exchange, JsonObject } from "@ondc-fd/fd-edge";
import type { Route } from "@ondc-fd/fd-routes";
import type { PlaygroundParts } from "./scenarios.ts";
import { scenarioTarget } from "./scenarios.ts";
import type { ApiData, FlowMap, MappedStep, TransactionCache } from "./workbench/mapper.ts";
import { buildFlowMap, nextStep } from "./workbench/mapper.ts";
import type { Carry, FlowConfig } from "./workbench/steps.ts";
import { learn, newCarry, sendInvestorStep, sendIssuerStep } from "./workbench/steps.ts";

export type TesterRole = "INVESTOR_APP" | "DEPOSIT_ISSUER";

export interface TesterRun {
  id: string;
  flowId: string;
  role: TesterRole;
  /** The flow's transaction: the run's own as investor app; the workbench's, once seen, as issuer. */
  tx?: string;
  auto: boolean;
  state: "waiting for the workbench" | "running" | "done";
  startedSeq: number;
  errors: string[];
  carry: Carry;
  /** Applications and quotes in the run (GETs carry no transaction_id). */
  objects: Set<string>;
  busy: boolean;
}

export interface RunView {
  id: string;
  flowId: string;
  role: TesterRole;
  tx?: string;
  auto: boolean;
  state: TesterRun["state"];
  errors: string[];
  next?: { key: string; type: string; yours: boolean; waitingFor?: string };
  steps: MappedStep[];
  missedSteps: MappedStep[];
  exchanges: { seq: number; at: string; direction: string; action: string; status: number | null; error?: string; code?: string; findings: string[]; request: string; response: string }[];
}

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): JsonObject => (isObj(v) ? v : {});
const parse = (text: string): JsonObject => {
  try {
    return obj(JSON.parse(text));
  } catch {
    return {};
  }
};

export class Tester {
  readonly flows: FlowConfig[];
  private readonly parts: PlaygroundParts;
  private readonly routes: Route[];
  /** The workbench's issuer, as registered with this participant. */
  private readonly workbenchIssuer: string;
  private readonly runs = new Map<string, TesterRun>();

  constructor(o: { parts: PlaygroundParts; routes: Route[]; flows: FlowConfig[]; workbenchIssuer: string }) {
    this.parts = o.parts;
    this.routes = o.routes;
    this.flows = o.flows;
    this.workbenchIssuer = o.workbenchIssuer;
    o.parts.evidence.onRecord((e) => this.onRecord(e));
  }

  list(): TesterRun[] {
    return [...this.runs.values()];
  }

  /** Starts a run of `flowId` as `role`. As investor app the first step goes out at once in auto mode. */
  start(flowId: string, role: TesterRole, auto: boolean): TesterRun {
    const flow = this.flow(flowId);
    const owner = role === "INVESTOR_APP" ? "BAP" : "BPP";
    if (role === "DEPOSIT_ISSUER" && flow.sequence[0]?.owner === owner) throw new Error(`${flowId} starts with the issuer`);
    if (role === "DEPOSIT_ISSUER" && this.list().some((r) => r.role === role && r.state === "waiting for the workbench")) throw new Error("an issuer run is already waiting for the workbench's first request");
    const run: TesterRun = { id: randomUUID().slice(0, 8), flowId, role, auto, state: role === "INVESTOR_APP" ? "running" : "waiting for the workbench", startedSeq: this.parts.evidence.since(0).at(-1)?.seq ?? 0, errors: [], carry: newCarry(), objects: new Set(), busy: false };
    if (role === "INVESTOR_APP") run.tx = randomUUID();
    this.runs.set(run.id, run);
    if (auto) this.kick(run);
    return run;
  }

  setAuto(id: string, auto: boolean): TesterRun {
    const run = this.get(id);
    run.auto = auto;
    if (auto) this.kick(run);
    return run;
  }

  get(id: string): TesterRun {
    const run = this.runs.get(id);
    if (!run) throw new Error(`no run ${id}`);
    return run;
  }

  remove(id: string): void {
    this.runs.delete(id);
  }

  /** Sends the run's next step, if it is the participant's. */
  async sendNext(id: string): Promise<Exchange[]> {
    const run = this.get(id);
    if (run.busy) throw new Error("a step is being sent");
    const next = this.next(run);
    if (!next) throw new Error(run.state === "done" ? "the flow is complete" : "waiting for the workbench's first request");
    if (!next.yours) throw new Error(`the next step, ${next.key}, is the workbench's`);
    if (next.waitingFor) throw new Error(next.waitingFor);
    const flow = this.flow(run.flowId);
    const step = flow.sequence.find((s) => s.key === next.key)!;
    run.busy = true;
    try {
      if (run.role === "INVESTOR_APP") return [await sendInvestorStep(scenarioTarget(this.parts, this.workbenchIssuer), run.carry, run.flowId, step, run.tx!)];
      const issuer = this.parts.issuer;
      if (!issuer) throw new Error("this participant has no issuer");
      return await sendIssuerStep(scenarioTarget(this.parts), issuer, run.flowId, step, run.tx!);
    } catch (e) {
      run.errors.push(`${step.key}: ${(e as Error).message}`);
      run.auto = false; // stop rather than retry a step that failed
      throw e;
    } finally {
      run.busy = false;
      if (run.auto) this.kick(run);
    }
  }

  view(id: string): RunView {
    const run = this.get(id);
    const map = this.map(run);
    const next = this.next(run, map);
    return {
      id: run.id,
      flowId: run.flowId,
      role: run.role,
      ...(run.tx ? { tx: run.tx } : {}),
      auto: run.auto,
      state: run.state,
      errors: run.errors,
      ...(next ? { next } : {}),
      steps: map?.sequence ?? this.flow(run.flowId).sequence.map((s, index) => ({ status: "WAITING" as const, actionId: s.key, owner: s.owner, actionType: s.type, index, unsolicited: s.unsolicited, pairActionId: s.pair })),
      missedSteps: map?.missedSteps ?? [],
      exchanges: this.exchanges(run).map((e) => ({ seq: e.seq, at: e.at, direction: e.direction, action: e.action ?? "", status: e.status, ...(e.error ? { error: e.error } : {}), ...(typeof obj(parse(e.responseBody)["error"])["code"] === "string" ? { code: String(obj(parse(e.responseBody)["error"])["code"]) } : typeof obj(obj(parse(e.requestBody)["message"])["error"])["code"] === "string" ? { code: String(obj(obj(parse(e.requestBody)["message"])["error"])["code"]) } : {}), findings: e.findings.filter((f) => f.severity === "error").map((f) => `${f.code}: ${f.message}${f.fieldPath ? ` at ${f.fieldPath}` : ""}`), request: e.requestBody, response: e.responseBody })),
    };
  }

  // ── internals ──────────────────────────────────────────────────────────────────────────

  private flow(id: string): FlowConfig {
    const f = this.flows.find((x) => x.id === id);
    if (!f) throw new Error(`no flow ${id}`);
    return f;
  }

  private onRecord(e: Exchange) {
    for (const run of this.runs.values()) {
      if (run.state === "waiting for the workbench" && e.direction === "in" && e.seq > run.startedSeq && e.action === this.flow(run.flowId).sequence[0]?.type && e.transactionId && ![...this.runs.values()].some((r) => r.tx === e.transactionId)) {
        // The workbench's investor app started the flow: this is its transaction.
        run.tx = e.transactionId;
        run.state = "running";
        this.parts.issuer?.script(run.tx, {});
      }
      if (!run.tx || !this.belongs(run, e)) continue;
      this.note(run, e);
      if (run.role === "INVESTOR_APP") learn(run.carry, e, true);
      if (run.auto) this.kick(run);
    }
  }

  /** Whether `e` is in the run: its transaction, or (a GET) about one of its applications. */
  private belongs(run: TesterRun, e: Exchange): boolean {
    if (e.seq <= run.startedSeq) return false;
    if (e.transactionId === run.tx) return true;
    const req = parse(e.requestBody);
    if (isObj(req["context"])) {
      const corr = obj(obj(req["fdEnvelope"])["correlation"]);
      return typeof corr["applicationId"] === "string" && run.objects.has(corr["applicationId"]);
    }
    return [...run.objects].some((id) => e.url.includes(`/${encodeURIComponent(id)}`));
  }

  /** Remembers the run's applications and quotes, so its GETs are recognised. */
  private note(run: TesterRun, e: Exchange) {
    for (const body of [parse(e.requestBody), parse(e.responseBody)]) {
      const m = obj(body["message"]);
      for (const id of [obj(m["application"])["applicationId"], obj(obj(body["fdEnvelope"])["correlation"])["applicationId"], ...((m["consents"] as JsonObject[] | undefined) ?? []).map((c) => obj(c)["applicationId"])]) {
        if (typeof id === "string") run.objects.add(id);
      }
    }
  }

  private exchanges(run: TesterRun): Exchange[] {
    if (!run.tx) return [];
    return this.parts.evidence.since(run.startedSeq).filter((e) => e.action && this.belongs(run, e));
  }

  private map(run: TesterRun): FlowMap | undefined {
    if (!run.tx) return undefined;
    const apiList: ApiData[] = this.exchanges(run)
      .filter((e) => !(e.direction === "in" && e.status === null))
      .map((e) => {
        const ctx = obj(parse(e.requestBody)["context"]);
        const answer = parse(e.responseBody);
        const sentId = typeof ctx["message_id"] === "string" ? String(ctx["message_id"]) : `${e.method} ${e.url} ${e.seq}`;
        // A deliberate replay is its own step (scenario 35), received (replayOf) or sent (edit).
        const replay = e.replayOf !== undefined || e.edit?.startsWith("replay");
        return { entryType: "API", action: e.action!, payloadId: String(e.seq), messageId: replay ? `${sentId}#replay` : sentId, response: e.responseBody ? (Object.keys(answer).length ? answer : e.responseBody) : { status: e.status, error: e.error ?? null }, timestamp: e.at };
      });
    const t: TransactionCache = { flowId: run.flowId, latestAction: "", latestTimestamp: "", subscriberType: run.role === "INVESTOR_APP" ? "BAP" : "BPP", messageIds: [], apiList };
    return buildFlowMap(t, this.flow(run.flowId), "AVAILABLE");
  }

  private next(run: TesterRun, map = this.map(run)): RunView["next"] {
    if (!map) return undefined;
    const n = nextStep(map);
    if (!n) {
      run.state = "done";
      return undefined;
    }
    const yours = n.status === "LISTENING";
    const callback = this.routes.find((r) => r.action === n.actionType)?.kind === "callback";
    return { key: n.actionId, type: n.actionType, yours, ...(yours && callback ? { waitingFor: `${n.actionType} is a callback: the issuer sends it by itself in answer to the request` } : {}) };
  }

  /** In auto mode: sends the next step once it is the participant's. */
  private kick(run: TesterRun) {
    setTimeout(() => {
      if (!run.auto || run.busy || !this.runs.has(run.id)) return;
      const next = this.next(run);
      if (next?.yours && !next.waitingFor) void this.sendNext(run.id).catch(() => {});
    }, 50);
  }
}
