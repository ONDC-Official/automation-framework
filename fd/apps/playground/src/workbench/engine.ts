/**
 * FD on the Beckn workbench: what a Beckn domain's api-service and mock service do for the
 * website, done for FD by the FD workbench, over the same shared state.
 *
 *   api-service's part   every message between the participant and the workbench in a flow is
 *                        recorded: the payload in automation-db (`POST /payload`), an entry in the
 *                        transaction's apiList (Redis `<txId>::<subscriberUrl>`); the first
 *                        message of a flow the participant starts binds to the waiting
 *                        expectation (Redis `<subscriberUrl>`), and the session's flowMap and
 *                        transactionIds are updated (Redis `<sessionId>`); flow status
 *                        (`FLOW_STATUS_<txId>::<subscriberUrl>`) goes back to AVAILABLE once a
 *                        message the workbench sent is answered.
 *   mock service's part  POST flows/new, POST flows/proceed, GET flows/current-status, with the
 *                        mock's mapper and dispatch rules (mapper.ts), over the session's flows
 *                        (the FD build's, from the config service, as for any domain). The
 *                        workbench's own steps are sent by its FD counterparty (steps.ts): as
 *                        investor app, each request; as issuer, the webhooks the flow names (its
 *                        callbacks the issuer answers by itself).
 */
import { randomUUID } from "node:crypto";
import type { Evidence, Exchange, JsonObject } from "@ondc-fd/fd-edge";
import { uriWithin } from "@ondc-fd/fd-edge";
import type { RunTarget } from "@ondc-fd/fd-scenarios";
import type { Route } from "@ondc-fd/fd-routes";
import type { PlaygroundParts } from "../scenarios.ts";
import { scenarioTarget } from "../scenarios.ts";
import type { ApiData, FlowStatus, TransactionCache } from "./mapper.ts";
import { buildFlowMap, DISPATCH, nextStep } from "./mapper.ts";
import type { RedisClient } from "./redis.ts";
import type { Carry, FlowConfig as Flow } from "./steps.ts";
import { BEFORE_PARTICIPANT_STEP, ISSUER_SCRIPTS, learn, newCarry, sendInvestorStep, sendIssuerStep } from "./steps.ts";

/** The website's session record (Redis `<sessionId>`), as the website's backend writes it. */
interface SessionCache {
  transactionIds: string[];
  flowMap: Record<string, string | undefined>;
  npType: "BAP" | "BPP";
  domain: string;
  version: string;
  subscriberId?: string;
  subscriberUrl: string;
  usecaseId: string;
  flowConfigs: Record<string, Flow>;
  [k: string]: unknown;
}
interface Expectation {
  sessionId: string;
  flowId: string;
  expectedAction?: string;
  expireAt: string;
}

export interface ActionResponse {
  success: boolean;
  message: string;
  jobIds?: string[];
  inputs?: unknown;
}

export interface EngineOptions {
  redis: RedisClient;
  /** automation-db, where payloads are kept (the website reads them by payloadId). */
  db?: { url: string; apiKey?: string };
  parts: () => PlaygroundParts;
  evidence: Evidence;
  routes: Route[];
}

const FLOW_STATUS_TTL = 5 * 60 * 60;
const EXPECTATION_MS = 5 * 60 * 1000;
const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): JsonObject => (isObj(v) ? v : {});
const parse = (text: string): JsonObject => {
  try {
    const v = JSON.parse(text) as unknown;
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
};

export class WorkbenchEngine {
  private readonly o: EngineOptions;
  /** subscriberUrl → its session, for sessions this engine has seen. */
  private readonly sessions = new Map<string, { sessionId: string; npType: "BAP" | "BPP" }>();
  /** signer subscriber_id → subscriberUrl (GETs carry no context). */
  private readonly urlOfSigner = new Map<string, string>();
  /** subscriberUrl → the transaction it is in now (for messages without a context). */
  private readonly current = new Map<string, string>();
  /** applicationId / depositId → transaction (webhooks carry their own transaction_id). */
  private readonly txOfObject = new Map<string, { sub: string; tx: string }>();
  /** transaction → what the workbench's investor app has learnt in that flow. */
  private readonly carry = new Map<string, Carry>();
  /** transaction → the workbench step it last sent, so a step that did not move the flow is not re-sent on its own. */
  private readonly lastSent = new Map<string, string>();
  /** Scenario set-ups already done (transaction|step). */
  private readonly prepared = new Set<string>();
  private readonly queue = new Map<string, Promise<unknown>>();

  constructor(o: EngineOptions) {
    this.o = o;
    o.evidence.onRecord((e) => void this.serial(`record`, () => this.onExchange(e)).catch(() => {}));
  }

  /** Runs `fn` after everything queued under `key`, so records and dispatches keep their order. */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queue.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    this.queue.set(key, run.catch(() => undefined));
    return run;
  }

  // ── shared state ──────────────────────────────────────────────────────────────────────

  private session(sessionId: string) {
    return this.o.redis.getJson<SessionCache>(sessionId);
  }
  private txKey = (tx: string, sub: string) => `${tx}::${sub}`;
  private async flowStatus(tx: string, sub: string): Promise<FlowStatus> {
    try {
      const v = await this.o.redis.getJson<{ status: FlowStatus }>(`FLOW_STATUS_${tx}::${sub}`);
      return v?.status ?? "AVAILABLE";
    } catch {
      return "AVAILABLE";
    }
  }
  private setFlowStatus(tx: string, sub: string, status: FlowStatus) {
    return this.o.redis.setJson(`FLOW_STATUS_${tx}::${sub}`, { status }, FLOW_STATUS_TTL);
  }
  private remember(sessionId: string, s: SessionCache) {
    this.sessions.set(s.subscriberUrl, { sessionId, npType: s.npType });
    if (s.subscriberId) this.urlOfSigner.set(s.subscriberId, s.subscriberUrl);
  }

  /** The session gains a transaction for a flow (api-service's part). */
  private async bind(sessionId: string, flowId: string, tx: string) {
    const s = await this.session(sessionId);
    if (!s) return;
    s.flowMap = { ...(s.flowMap ?? {}), [flowId]: tx };
    if (!s.transactionIds.includes(tx)) s.transactionIds.push(tx);
    const ttl = 3600 * 24 * 4;
    await this.o.redis.setJson(sessionId, s, ttl);
  }

  private async newTransaction(sessionId: string, flowId: string, tx: string, sub: string, npType: "BAP" | "BPP", type: "default" | "manual") {
    const t: TransactionCache = { sessionId, flowId, latestAction: "", latestTimestamp: "", type, subscriberType: npType, messageIds: [], apiList: [] };
    await this.o.redis.setJson(this.txKey(tx, sub), t);
    await this.bind(sessionId, flowId, tx);
    this.current.set(sub, tx);
    // The participant is the investor app: the workbench's issuer sends this flow's issuer-initiated steps when it reaches them.
    if (npType === "BAP") this.o.parts().issuer?.script(tx, ISSUER_SCRIPTS[flowId] ?? {});
    return t;
  }

  /** createExpectation (workbench-cache.ts): the participant's next request starts this flow. */
  private async expect(sub: string, flowId: string, sessionId: string, action: string) {
    const existing = (await this.o.redis.getJson<{ activeSessions: Expectation[] }>(sub)) ?? { activeSessions: [] };
    const now = new Date();
    existing.activeSessions = existing.activeSessions.filter((x) => {
      if (new Date(x.expireAt) < now) return false;
      if (x.sessionId === sessionId) throw new Error(`Failed to create expectation: Expectation already exists for sessionId: ${sessionId} and flowId: ${flowId}`);
      if (x.expectedAction === action) throw new Error(`Failed to create expectation: Expectation already exists for the action: ${action}`);
      return true;
    });
    existing.activeSessions.push({ sessionId, flowId, expectedAction: action, expireAt: new Date(Date.now() + EXPECTATION_MS).toISOString() });
    await this.o.redis.setJson(sub, existing);
  }

  /** The expectation an incoming request from `sub` fulfils, removed. */
  private async takeExpectation(sub: string, action: string): Promise<Expectation | undefined> {
    const existing = await this.o.redis.getJson<{ activeSessions: Expectation[] }>(sub);
    if (!existing) return undefined;
    const now = new Date();
    const live = existing.activeSessions.filter((x) => new Date(x.expireAt) >= now);
    const hit = live.find((x) => x.expectedAction === action);
    if (!hit) return undefined;
    existing.activeSessions = live.filter((x) => x !== hit);
    await this.o.redis.setJson(sub, existing);
    return hit;
  }

  // ── recording (api-service's part) ─────────────────────────────────────────────────────

  /** The participant's subscriberUrl on an exchange, if it is a session's participant. */
  private participantUrl(e: Exchange, ctx: JsonObject): string | undefined {
    if (e.direction === "out") {
      for (const sub of this.sessions.keys()) if (uriWithin(e.url, sub)) return sub;
      return undefined;
    }
    // The participant is the other end: the issuer (bpp_uri) when the workbench's investor app receives.
    const field = e.role === "INVESTOR_APP" || e.role === "investor-app" ? "bpp_uri" : "bap_uri";
    const claimed = typeof ctx[field] === "string" ? String(ctx[field]) : undefined;
    if (claimed) {
      for (const sub of this.sessions.keys()) if (claimed === sub || uriWithin(claimed, sub)) return sub;
      return undefined;
    }
    return e.counterparty ? this.urlOfSigner.get(e.counterparty) : undefined;
  }

  private async onExchange(e: Exchange): Promise<void> {
    if (!e.action || e.status === null && e.direction === "in") return;
    const req = parse(e.requestBody);
    const ctx = obj(req["context"]);
    const sub = this.participantUrl(e, ctx);
    if (!sub) return;
    const known = this.sessions.get(sub)!;
    if (e.direction === "in" && e.counterparty && e.counterpartyVerified !== false) this.urlOfSigner.set(e.counterparty, sub);

    const corr = obj(obj(req["fdEnvelope"])["correlation"]);
    const linked = [corr["applicationId"], corr["depositId"]].map((v) => (typeof v === "string" ? this.txOfObject.get(v) : undefined)).find((v) => v && v.sub === sub);
    let tx = (typeof ctx["transaction_id"] === "string" ? (ctx["transaction_id"] as string) : undefined) ?? e.transactionId;
    let t = tx ? await this.o.redis.getJson<TransactionCache>(this.txKey(tx, sub)) : null;
    if (!t && tx && e.direction === "in") {
      // The participant starts a flow: the request the waiting flow expects.
      const hit = await this.takeExpectation(sub, e.action);
      if (hit) t = await this.newTransaction(hit.sessionId, hit.flowId, tx, sub, known.npType, "default");
    }
    if (!t && linked) {
      // A webhook carries its own transaction_id: it belongs to the flow its application or deposit is in.
      tx = linked.tx;
      t = await this.o.redis.getJson<TransactionCache>(this.txKey(tx, sub));
    }
    if (!t && !isObj(req["context"])) {
      tx = this.current.get(sub);
      t = tx ? await this.o.redis.getJson<TransactionCache>(this.txKey(tx, sub)) : null;
    }
    if (!t || !tx) return;

    const payloadId = randomUUID();
    const answer = parse(e.responseBody);
    const response: unknown = e.responseBody ? (Object.keys(answer).length ? answer : e.responseBody) : { status: e.status, error: e.error ?? null };
    // A deliberate replay (scenario 35) is a step of its own in its flow, placed when it happened: the
    // history reducer would otherwise fold it into the original, whose message_id and timestamp it repeats.
    const replay = e.edit?.startsWith("replay") === true;
    const timestamp = !replay && typeof ctx["timestamp"] === "string" ? (ctx["timestamp"] as string) : e.at;
    const sentId = typeof ctx["message_id"] === "string" ? (ctx["message_id"] as string) : (e.messageId ?? `${e.method} ${e.url} ${e.seq}`);
    const messageId = replay ? `${sentId}#replay` : sentId;
    const entry: ApiData = { entryType: "API", action: e.action, payloadId, messageId, response, timestamp };
    t.apiList.push(entry);
    t.latestAction = e.action;
    t.latestTimestamp = timestamp;
    if (!t.messageIds.includes(messageId)) t.messageIds.push(messageId);
    await this.o.redis.setJson(this.txKey(tx, sub), t);
    this.current.set(sub, tx);
    for (const id of [corr["applicationId"], corr["depositId"], obj(obj(answer["message"])["application"])["applicationId"], obj(obj(req["message"])["application"])["applicationId"]]) {
      if (typeof id === "string") this.txOfObject.set(id, { sub, tx });
    }
    if (known.npType === "BPP") learn(this.carryOf(tx), e, true);
    await this.store(t.sessionId ?? known.sessionId, t.flowId, tx, e, req, answer, payloadId, messageId);

    // A message moves the flow on (the mock's manual/:action → actUponFlow, and its own steps' completion).
    if (t.sessionId) void this.serial(`flow:${tx}`, () => this.act(t!.sessionId!, tx!, sub)).catch(() => {});
  }

  /** The payload, kept in automation-db as api-service keeps it. */
  private async store(sessionId: string, flowId: string, tx: string, e: Exchange, req: JsonObject, answer: JsonObject, payloadId: string, messageId: string) {
    if (!this.o.db) return;
    const ctx = obj(req["context"]);
    const jsonRequest = Object.keys(req).length ? req : { method: e.method, url: e.url };
    const body = {
      messageId,
      transactionId: tx,
      flowId,
      payloadId,
      action: e.action,
      ...(typeof ctx["bpp_id"] === "string" ? { bppId: ctx["bpp_id"] } : {}),
      ...(typeof ctx["bap_id"] === "string" ? { bapId: ctx["bap_id"] } : {}),
      ...(e.authorization ? { reqHeader: e.authorization } : {}),
      jsonRequest,
      jsonResponse: { response: Object.keys(answer).length ? answer : e.responseBody || { status: e.status, error: e.error ?? null } },
      httpStatus: e.status ?? 0,
      sessionId,
    };
    try {
      await fetch(`${this.o.db.url.replace(/\/+$/, "")}/payload`, { method: "POST", headers: { "content-type": "application/json", ...(this.o.db.apiKey ? { "x-api-key": this.o.db.apiKey } : {}) }, body: JSON.stringify(body) });
    } catch {
      // The flow state is in Redis; a payload automation-db did not take only leaves its tab empty.
    }
  }

  private carryOf(tx: string): Carry {
    let c = this.carry.get(tx);
    if (!c) this.carry.set(tx, (c = newCarry()));
    return c;
  }

  // ── the mock service's part ────────────────────────────────────────────────────────────

  /** GET flows/current-status */
  async currentStatus(sessionId: string, tx: string) {
    const s = await this.session(sessionId);
    if (!s) throw new HttpError(500, `Session not found: ${sessionId}`);
    this.remember(sessionId, s);
    const t = await this.o.redis.getJson<TransactionCache>(this.txKey(tx, s.subscriberUrl));
    if (!t) throw new HttpError(500, `Transaction not found: ${tx}`);
    const flow = s.flowConfigs[t.flowId];
    if (!flow) throw new HttpError(500, `Flow not found: ${t.flowId}`);
    return buildFlowMap(t, flow, await this.flowStatus(tx, s.subscriberUrl));
  }

  /** POST flows/new */
  async newFlow(b: { session_id?: unknown; flow_id?: unknown; transaction_id?: unknown; inputs?: unknown }): Promise<ActionResponse> {
    if (typeof b.session_id !== "string" || typeof b.flow_id !== "string") throw new NackError("Error starting new flow");
    const s = await this.session(b.session_id);
    if (!s) throw new HttpError(500, `Session not found: ${b.session_id}`);
    this.remember(b.session_id, s);
    const flow = s.flowConfigs[b.flow_id];
    if (!flow) throw new NackError("Error starting new flow");
    const tx = typeof b.transaction_id === "string" ? b.transaction_id : randomUUID();
    const t: TransactionCache = { sessionId: b.session_id, flowId: b.flow_id, latestAction: "", latestTimestamp: "", type: "manual", subscriberType: s.npType, messageIds: [], apiList: [] };
    return this.serial(`flow:${tx}`, () => this.actOn(b.session_id as string, s, flow, tx, t, true));
  }

  /** POST flows/proceed */
  async proceed(b: { session_id?: unknown; transaction_id?: unknown; inputs?: unknown }): Promise<ActionResponse> {
    if (typeof b.session_id !== "string" || typeof b.transaction_id !== "string") throw new NackError("Error proceeding with flow");
    const s = await this.session(b.session_id);
    if (!s) throw new HttpError(500, `Session not found: ${b.session_id}`);
    this.remember(b.session_id, s);
    const t = await this.o.redis.getJson<TransactionCache>(this.txKey(b.transaction_id, s.subscriberUrl));
    if (!t) throw new HttpError(500, `Transaction not found: ${b.transaction_id}`);
    const flow = s.flowConfigs[t.flowId];
    if (!flow) throw new NackError("Error proceeding with flow");
    return this.serial(`flow:${b.transaction_id}`, () => this.actOn(b.session_id as string, s, flow, b.transaction_id as string, t, false));
  }

  private async act(sessionId: string, tx: string, sub: string): Promise<ActionResponse | undefined> {
    const s = await this.session(sessionId);
    const t = await this.o.redis.getJson<TransactionCache>(this.txKey(tx, sub));
    if (!s || !t) return undefined;
    const flow = s.flowConfigs[t.flowId];
    return flow ? this.actOn(sessionId, s, flow, tx, t, false, true) : undefined;
  }

  /** process-flow.ts actOnFlowService, for FD steps (no forms, inputs or extras). */
  private async actOn(sessionId: string, s: SessionCache, flow: Flow, tx: string, t: TransactionCache, fresh: boolean, auto = false): Promise<ActionResponse> {
    const sub = s.subscriberUrl;
    const status = await this.flowStatus(tx, sub);
    if (status === "SUSPENDED") return { success: false, message: "Flow is suspended, cannot process further" };
    const next = nextStep(buildFlowMap(t, flow, status));
    if (next && DISPATCH.has(next.status) && status === "AVAILABLE") {
      // The workbench's step. As issuer, a callback is answered by the issuer itself; anything else is sent.
      if (s.npType === "BAP" && !this.isWebhook(next.actionType)) return { success: true, message: "server is now responding with the mock data", jobIds: [] };
      // Sent already and the flow did not move (refused, or not recognised): Proceed tries again, auto does not.
      if (auto && this.lastSent.get(tx) === next.actionId) return { success: true, message: "No actionable step for this subscriber" };
      this.lastSent.set(tx, next.actionId);
      if (fresh) await this.newTransaction(sessionId, flow.id, tx, sub, s.npType, "manual");
      const jobId = randomUUID();
      await this.setFlowStatus(tx, sub, "WORKING");
      void this.dispatch(sessionId, s, flow, tx, next.actionId).then(async (sent) => {
        // What was sent is in the transaction before the flow moves on (records are queued as they happen).
        await this.serial("record", async () => {});
        await this.setFlowStatus(tx, sub, "AVAILABLE");
        // A step the workbench sent is done: carry on (the next step may be the workbench's again).
        // One it could not send stays next, for Proceed to try again.
        if (sent) await this.serial(`flow:${tx}`, () => this.act(sessionId, tx, sub)).catch(() => {});
      });
      return { success: true, message: "server is now responding with the mock data", jobIds: [jobId] };
    }
    if (next?.status === "LISTENING" && s.npType === "BAP") this.prepare(flow.id, tx, next.actionId);
    if (next?.status === "LISTENING" && next.expect && t.sessionId) {
      try {
        await this.expect(sub, flow.id, sessionId, next.actionType);
      } catch (e) {
        throw new NackError((e as Error).message);
      }
      return { success: true, message: "Mock Service is now listening for the next action" };
    }
    if (status === "WORKING") return { success: false, message: "Flow is already being processed" };
    if (!next) return { success: true, message: "No further action required for the flow" };
    return { success: true, message: "No actionable step for this subscriber" };
  }

  // ── the workbench's own steps ─────────────────────────────────────────────────────────

  private isWebhook(action: string) {
    return this.o.routes.find((r) => r.action === action)?.kind === "webhook";
  }

  /** Scenario set-up before the participant's step (scenario 6: the quote expires first). */
  private prepare(flowId: string, tx: string, stepKey: string) {
    const what = BEFORE_PARTICIPANT_STEP[flowId]?.[stepKey];
    if (!what || this.prepared.has(`${tx}|${stepKey}`)) return;
    const issuer = this.o.parts().issuer;
    const applicationId = issuer?.applicationIn(tx);
    if (!issuer || !applicationId) return;
    this.prepared.add(`${tx}|${stepKey}`);
    if (what === "expireQuote") issuer.expireQuote(applicationId);
  }

  /** The participant's counterpart: the workbench's issuer, or the participant issuer as the workbench's investor app sees it. */
  private target(s: SessionCache): RunTarget {
    const parts = this.o.parts();
    if (s.npType === "BAP") return scenarioTarget(parts);
    const p = parts.participants().find((x) => x.subscriber_url === s.subscriberUrl || (s.subscriberId && x.subscriber_id === s.subscriberId));
    if (!p) throw new Error(`${s.subscriberUrl} is not in the workbench's Registry`);
    return scenarioTarget(parts, p.subscriber_id);
  }

  private async dispatch(_sessionId: string, s: SessionCache, flow: Flow, tx: string, stepKey: string): Promise<boolean> {
    const step = flow.sequence.find((x) => x.key === stepKey);
    if (!step) return false;
    try {
      if (s.npType === "BAP") {
        const issuer = this.o.parts().issuer;
        if (!issuer) throw new Error("the workbench has no issuer of its own");
        await sendIssuerStep(this.target(s), issuer, flow.id, step, tx);
      } else {
        await sendInvestorStep(this.target(s), this.carryOf(tx), flow.id, step, tx);
      }
      return true;
    } catch (e) {
      console.error(`[workbench] ${flow.id} ${step.key}: ${(e as Error).message}`);
      return false;
    }
  }
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
/** A mock-service refusal: HTTP 200 with a NACK and error 31001, as the mock answers. */
export class NackError extends Error {}
