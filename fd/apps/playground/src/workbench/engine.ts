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
 *                        workbench's own steps are sent by its FD counterparty (builders/): as
 *                        investor app, each request; as issuer, the webhooks the flow names (its
 *                        callbacks the issuer answers by itself).
 */
import { randomUUID } from "node:crypto";
import type { Evidence, Exchange, Identity, JsonObject } from "@ondc-fd/fd-edge";
import { uriWithin } from "@ondc-fd/fd-edge";
import type { Counterparty } from "@ondc-fd/fd-scenarios";
import type { Route } from "@ondc-fd/fd-routes";
import type { WorkbenchParts } from "./counterparty.ts";
import { counterpartyFor } from "./counterparty.ts";
import type { ApiData, FlowMap, FlowStatus, TransactionCache } from "./mapper.ts";
import { buildFlowMap, DISPATCH, nextStep } from "./mapper.ts";
import type { RedisClient } from "./redis.ts";
import type { FlowConfig as Flow } from "./flow.ts";
import type { Carry } from "./carry.ts";
import { learn, newCarry } from "./carry.ts";
import { sendInvestorStep } from "./builders/index.ts";
import { sendIssuerStep } from "./builders/issuer.ts";
import type { Directives } from "./directives.ts";
import { issuerScript, loadDirectives, setUpBefore, unplayable, withFlowDirectives } from "./directives.ts";
import { judge } from "./judge.ts";
import { isObj, obj, parse } from "./json.ts";
import type { SessionSettings } from "./settings.ts";
import { settingsOf } from "./settings.ts";
import { EngineMemory } from "./memory.ts";
import { FlowSource } from "./flow-source.ts";
import { SessionRecords } from "./records.ts";
import { DIRECTIVES_TTL_MS, EXPECTATION_MS, FLOW_STATUS_TTL, MAX_IDLE_MS } from "./constants.ts";
import { HttpError, NackError } from "./errors.ts";
export { MAX_IDLE_MS };
export { HttpError, NackError };

/** The website's session record (Redis `<sessionId>`), as the website's backend writes it. */
export interface SessionCache {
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
export interface Expectation {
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
  parts: () => WorkbenchParts;
  evidence: Evidence;
  routes: Route[];
  /** The flows' directives, fixed (tests). Otherwise read from FD's build in automation-db (`db`). */
  directives?: Directives;
  /** The clock for idle transactions (tests). */
  now?: () => number;
}

/**
 * A subscriber URL the website's testing mode gives (`https://testing`): the workbench's own
 * api-service endpoint for FD. The website opens two sessions, a BPP session on `seller` (the
 * workbench's issuer) and a BAP session on `buyer` (its investor app), so each session's
 * participant is the other session's counterpart: the workbench against itself, as for a Beckn domain.
 */
const TESTING_MODE = /\/api-service\/ONDC:FIS14:FD\/[^/]+\/(buyer|seller)\/?$/;
const pathOf = (url: string) => {
  try {
    return new URL(url, "https://x").pathname;
  } catch {
    return "";
  }
};
/** How long the directives read from automation-db are used before they are read again (a new `fd:load`). */

export class WorkbenchEngine {
  private readonly o: EngineOptions;
  /** What the engine remembers between messages (memory.ts). */
  private readonly mem: EngineMemory;
  /** FD's flows with their directives (flow-source.ts). */
  private readonly flows: FlowSource;
  /** The website's records in Redis (records.ts). */
  private readonly rec: SessionRecords;

  private readonly queue = new Map<string, Promise<unknown>>();

  constructor(o: EngineOptions) {
    this.o = o;
    this.mem = new EngineMemory(o);
    this.flows = new FlowSource(o);
    this.rec = new SessionRecords(o, this.mem, this.flows);
    o.evidence.onRecord((e) => void this.serial(`record`, () => this.onExchange(e)).catch(() => {}));
  }

  /** Runs `fn` after everything queued under `key`, so records and dispatches keep their order. */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queue.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    this.queue.set(key, run.catch(() => undefined));
    return run;
  }

  private remember(sessionId: string, s: SessionCache) {
    // Most recently active last: sessionAt prefers it among testing-mode sessions.
    this.mem.sessions.delete(s.subscriberUrl);
    this.mem.sessions.set(s.subscriberUrl, { sessionId, npType: s.npType });
    if (s.subscriberId) this.mem.urlOfSigner.set(s.subscriberId, s.subscriberUrl);
    const own = this.ownParticipant(s.subscriberUrl);
    if (own) this.mem.urlOfSigner.set(own.subscriberId, s.subscriberUrl);
  }

  /** In testing mode, the session's participant is the workbench's own: `seller` its issuer, `buyer` its investor app. */
  private ownParticipant(sub: string): Identity | undefined {
    const m = TESTING_MODE.exec(pathOf(sub));
    if (!m) return undefined;
    return this.o.parts().identities[m[1] === "seller" ? "DEPOSIT_ISSUER" : "INVESTOR_APP"];
  }

  /**
   * The session whose participant is at `url`: its subscriber URL, or in testing mode the workbench's own part it names.
   * Testing-mode sessions on another origin (the website's VITE_BASE_URL changed) stay remembered, and all of them name
   * the same own part, so the most recently active one is taken, not the first ever seen.
   */
  private sessionAt(url: string): string | undefined {
    const subs = [...this.mem.sessions.keys()];
    const exact = subs.find((sub) => uriWithin(url, sub));
    if (exact) return exact;
    return subs.reverse().find((sub) => {
      const own = this.ownParticipant(sub);
      return own !== undefined && uriWithin(url, own.uri);
    });
  }

  /** The participant's subscriberUrl on an exchange, if it is a session's participant. */
  private participantUrl(e: Exchange, ctx: JsonObject): string | undefined {
    if (e.direction === "out") return this.sessionAt(e.url);
    // The participant is the other end: the issuer (bpp_uri) when the workbench's investor app receives.
    const field = e.role === "INVESTOR_APP" || e.role === "investor-app" ? "bpp_uri" : "bap_uri";
    const claimed = typeof ctx[field] === "string" ? String(ctx[field]) : undefined;
    if (claimed) return this.sessionAt(claimed);
    return e.counterparty ? this.mem.urlOfSigner.get(e.counterparty) : undefined;
  }

  private async onExchange(e: Exchange): Promise<void> {
    if (!e.action || e.status === null && e.direction === "in") return;
    const req = parse(e.requestBody);
    const ctx = obj(req["context"]);
    const sub = this.participantUrl(e, ctx);
    if (!sub) return;
    const known = this.mem.sessions.get(sub)!;
    if (e.direction === "in" && e.counterparty && e.counterpartyVerified !== false) this.mem.urlOfSigner.set(e.counterparty, sub);

    const corr = obj(obj(req["fdEnvelope"])["correlation"]);
    const linked = [corr["applicationId"], corr["depositId"]].map((v) => (typeof v === "string" ? this.mem.txOfObject.get(`${v}::${sub}`) : undefined)).find((v) => v !== undefined);
    let tx = (typeof ctx["transaction_id"] === "string" ? (ctx["transaction_id"] as string) : undefined) ?? e.transactionId;
    let t = tx ? await this.o.redis.getJson<TransactionCache>(this.rec.txKey(tx, sub)) : null;
    if (!t && tx && e.direction === "in") {
      // The participant starts a flow: the request the waiting flow expects.
      const hit = await this.rec.takeExpectation(sub, e.action);
      if (hit) t = await this.rec.newTransaction(hit.sessionId, hit.flowId, tx, sub, known.npType, "default");
    }
    if (!t && linked) {
      // A webhook carries its own transaction_id: it belongs to the flow its application or deposit is in.
      tx = linked.tx;
      t = await this.o.redis.getJson<TransactionCache>(this.rec.txKey(tx, sub));
    }
    if (!t && !isObj(req["context"])) {
      tx = this.mem.current.get(sub);
      t = tx ? await this.o.redis.getJson<TransactionCache>(this.rec.txKey(tx, sub)) : null;
    }
    if (!t || !tx) return;

    const payloadId = randomUUID();
    const answer = parse(e.responseBody);
    const response: unknown = e.responseBody ? (Object.keys(answer).length ? answer : e.responseBody) : { status: e.status, error: e.error ?? null };
    // A deliberate replay (scenario 35) is a step of its own in its flow, placed when it happened: the
    // history reducer would otherwise fold it into the original, whose message_id and timestamp it repeats.
    // On the receiving side (testing mode: the workbench's own issuer) the replay is the edge's
    // repeated message_id, counted as its step only where the flow sends one (`retry`): a redelivery stays folded.
    const replay = e.edit?.startsWith("replay") === true || (e.replayOf !== undefined && (await this.replayStep(t, known, tx, sub, e.action)));
    const timestamp = !replay && typeof ctx["timestamp"] === "string" ? (ctx["timestamp"] as string) : e.at;
    const sentId = typeof ctx["message_id"] === "string" ? (ctx["message_id"] as string) : (e.messageId ?? `${e.method} ${e.url} ${e.seq}`);
    const messageId = replay ? `${sentId}#replay` : sentId;
    const entry: ApiData = { entryType: "API", action: e.action, payloadId, messageId, response, timestamp };
    // The flow's own check of the participant's message (L2 for this step).
    const judged = await this.judged(t, known, e);
    if (judged) {
      entry.judged = { ...(judged.subStatus ? { subStatus: judged.subStatus } : {}), findings: judged.findings, ...(judged.rules ? { rules: judged.rules } : {}), ...(judged.passed ? { passed: judged.passed } : {}) };
      if (judged.findings.length) console.error(`[workbench] ${t.flowId} ${judged.step}: ${judged.findings.join("; ")}`);
    }
    t.apiList.push(entry);
    this.mem.touch(tx);
    t.latestAction = e.action;
    t.latestTimestamp = timestamp;
    if (!t.messageIds.includes(messageId)) t.messageIds.push(messageId);
    await this.o.redis.setJson(this.rec.txKey(tx, sub), t);
    this.mem.current.set(sub, tx);
    for (const id of [corr["applicationId"], corr["depositId"], obj(obj(answer["message"])["application"])["applicationId"], obj(obj(req["message"])["application"])["applicationId"]]) {
      if (typeof id === "string") this.mem.txOfObject.set(`${id}::${sub}`, { sub, tx });
    }
    if (known.npType === "BPP") learn(this.carryOf(tx), e, true);
    await this.store(t.sessionId ?? known.sessionId, t.flowId, tx, e, req, answer, payloadId, messageId);

    // A message moves the flow on (the mock's manual/:action → actUponFlow, and its own steps' completion).
    if (t.sessionId) void this.serial(`flow:${tx}`, () => this.act(t!.sessionId!, tx!, sub)).catch(() => {});
  }

  /** Whether the flow's next step is the deliberate replay (`retry`) of `action`. */
  private async replayStep(t: TransactionCache, known: { sessionId: string }, tx: string, sub: string, action: string): Promise<boolean> {
    const s = await this.rec.session(t.sessionId ?? known.sessionId);
    const flow = s ? await this.flows.flowOf(s, t.flowId).catch(() => undefined) : undefined;
    if (!flow) return false;
    const next = nextStep(buildFlowMap(t, flow, await this.rec.flowStatus(tx, sub)));
    return next?.actionType === action && flow.sequence.find((x) => x.key === next.actionId)?.scenario?.retry === true;
  }

  /** What the flow says about `e` (judge.ts), against the transaction before it. */
  private async judged(t: TransactionCache, known: { sessionId: string; npType: "BAP" | "BPP" }, e: Exchange) {
    try {
      const s = await this.rec.session(t.sessionId ?? known.sessionId);
      const flow = s ? await this.flows.flowOf(s, t.flowId) : undefined;
      return flow ? judge(flow, t, e, known.npType) : undefined;
    } catch (err) {
      console.error(`[workbench] ${t.flowId}: cannot check ${e.action}: ${(err as Error).message}`);
      return undefined;
    }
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
    let c = this.mem.carry.get(tx);
    if (!c) this.mem.carry.set(tx, (c = newCarry()));
    return c;
  }

  /**
   * The website session a message to the workbench belongs to, found by its participant: the
   * sender's URI in the context (bpp_uri when the workbench's investor app receives, bap_uri
   * otherwise), else the signer (a GET). With the session's settings and the message's transaction.
   */
  async messageSession(receiverRole: string, context: JsonObject | undefined, signer: string | undefined): Promise<{ sessionId: string; settings: SessionSettings; transaction: TransactionCache | null } | undefined> {
    const field = receiverRole === "INVESTOR_APP" ? "bpp_uri" : "bap_uri";
    const claimed = context && typeof context[field] === "string" ? (context[field] as string) : undefined;
    const sub = (claimed ? this.sessionAt(claimed) : undefined) ?? (signer ? this.mem.urlOfSigner.get(signer) : undefined);
    const known = sub ? this.mem.sessions.get(sub) : undefined;
    if (!sub || !known) return undefined;
    const s = await this.rec.session(known.sessionId);
    if (!s) return undefined;
    const tx = context && typeof context["transaction_id"] === "string" ? (context["transaction_id"] as string) : this.mem.current.get(sub);
    const transaction = tx ? await this.o.redis.getJson<TransactionCache>(this.rec.txKey(tx, sub)) : null;
    return { sessionId: known.sessionId, settings: settingsOf(s["sessionDifficulty"]), transaction };
  }

  /** The website's record of session `sessionId`. */
  sessionRecord(sessionId: string): Promise<SessionCache | null> {
    return this.rec.session(sessionId);
  }

  /** Flow `flowId` of a session as the report reads it: the flow (with its directives), its transaction and its state. */
  async flowRecord(s: SessionCache, flowId: string): Promise<{ flow: Flow; tx: string; t: TransactionCache; map: FlowMap } | undefined> {
    const tx = s.flowMap?.[flowId];
    if (!tx) return undefined;
    const t = await this.o.redis.getJson<TransactionCache>(this.rec.txKey(tx, s.subscriberUrl));
    const flow = await this.flows.flowOf(s, flowId);
    if (!t || !flow) return undefined;
    return { flow, tx, t, map: buildFlowMap(t, flow, await this.rec.flowStatus(tx, s.subscriberUrl)) };
  }

  /** GET flows/current-status */
  async currentStatus(sessionId: string, tx: string) {
    const s = await this.rec.session(sessionId);
    if (!s) throw new HttpError(500, `Session not found: ${sessionId}`);
    this.remember(sessionId, s);
    const t = await this.o.redis.getJson<TransactionCache>(this.rec.txKey(tx, s.subscriberUrl));
    if (!t) throw new HttpError(500, `Transaction not found: ${tx}`);
    const flow = await this.flows.flowOf(s, t.flowId);
    if (!flow) throw new HttpError(500, `Flow not found: ${t.flowId}`);
    return buildFlowMap(t, flow, await this.rec.flowStatus(tx, s.subscriberUrl));
  }

  /** POST flows/new */
  async newFlow(b: { session_id?: unknown; flow_id?: unknown; transaction_id?: unknown; inputs?: unknown }): Promise<ActionResponse> {
    if (typeof b.session_id !== "string" || typeof b.flow_id !== "string") throw new NackError("Error starting new flow");
    const s = await this.rec.session(b.session_id);
    if (!s) throw new HttpError(500, `Session not found: ${b.session_id}`);
    // Testing mode pairs a BPP session with the workbench's issuer (seller) and a BAP session with its investor app (buyer).
    const own = this.ownParticipant(s.subscriberUrl);
    if (own && (own.role === "DEPOSIT_ISSUER") !== (s.npType === "BPP")) {
      throw new NackError(`Testing mode: a ${s.npType} session's subscriber URL is the workbench's ${s.npType === "BPP" ? "seller" : "buyer"} endpoint, not ${s.subscriberUrl}`);
    }
    this.remember(b.session_id, s);
    const flow = await this.flows.flowOf(s, b.flow_id);
    if (!flow) throw new NackError("Error starting new flow");
    const tx = typeof b.transaction_id === "string" ? b.transaction_id : randomUUID();
    const t: TransactionCache = { sessionId: b.session_id, flowId: b.flow_id, latestAction: "", latestTimestamp: "", type: "manual", subscriberType: s.npType, messageIds: [], apiList: [] };
    return this.serial(`flow:${tx}`, () => this.actOn(b.session_id as string, s, flow, tx, t, true));
  }

  /** POST flows/proceed */
  async proceed(b: { session_id?: unknown; transaction_id?: unknown; inputs?: unknown }): Promise<ActionResponse> {
    if (typeof b.session_id !== "string" || typeof b.transaction_id !== "string") throw new NackError("Error proceeding with flow");
    const s = await this.rec.session(b.session_id);
    if (!s) throw new HttpError(500, `Session not found: ${b.session_id}`);
    this.remember(b.session_id, s);
    const t = await this.o.redis.getJson<TransactionCache>(this.rec.txKey(b.transaction_id, s.subscriberUrl));
    if (!t) throw new HttpError(500, `Transaction not found: ${b.transaction_id}`);
    const flow = await this.flows.flowOf(s, t.flowId);
    if (!flow) throw new NackError("Error proceeding with flow");
    return this.serial(`flow:${b.transaction_id}`, () => this.actOn(b.session_id as string, s, flow, b.transaction_id as string, t, false));
  }

  private async act(sessionId: string, tx: string, sub: string): Promise<ActionResponse | undefined> {
    const s = await this.rec.session(sessionId);
    const t = await this.o.redis.getJson<TransactionCache>(this.rec.txKey(tx, sub));
    if (!s || !t) return undefined;
    const flow = await this.flows.flowOf(s, t.flowId);
    return flow ? this.actOn(sessionId, s, flow, tx, t, false, true) : undefined;
  }

  /** process-flow.ts actOnFlowService, for FD steps (no forms, inputs or extras). */
  private async actOn(sessionId: string, s: SessionCache, flow: Flow, tx: string, t: TransactionCache, fresh: boolean, auto = false): Promise<ActionResponse> {
    const sub = s.subscriberUrl;
    this.mem.touch(tx);
    const status = await this.rec.flowStatus(tx, sub);
    if (status === "SUSPENDED") return { success: false, message: "Flow is suspended, cannot process further" };
    const next = nextStep(buildFlowMap(t, flow, status));
    if (next && DISPATCH.has(next.status) && status === "AVAILABLE") {
      // The workbench's step. As issuer, a callback is answered by the issuer itself; anything else is sent.
      if (s.npType === "BAP" && !this.isWebhook(next.actionType)) return { success: true, message: "server is now responding with the mock data", jobIds: [] };
      // Testing mode: the workbench's investor app starts the flow once the investor-app session runs it too (either tab may start first).
      if (s.npType === "BPP" && t.apiList.length === 0 && this.ownParticipant(sub)) {
        const partner = sub.replace(/\/seller\/?$/, "/buyer");
        if (!(await this.rec.listening(partner, flow.id, next.actionType))) {
          if (fresh) await this.rec.newTransaction(sessionId, flow.id, tx, sub, s.npType, "manual");
          this.mem.waiting.set(`${flow.id}|${partner}`, { sessionId, tx, sub });
          return { success: true, message: `Testing mode: waiting for the investor-app session to start ${flow.id}` };
        }
      }
      // Testing mode: the issuer is the workbench's own, so the step's set-up (scenario 6: the quote expires) is done
      // here, before sending, rather than when the investor-app session reaches it (which may be after the message lands).
      if (s.npType === "BPP" && this.ownParticipant(sub)) this.prepare(flow, tx, next.actionId);
      // Sent already and the flow did not move (refused, or not recognised): Proceed tries again, auto does not.
      if (auto && this.mem.lastSent.get(this.rec.txKey(tx, sub)) === next.actionId) return { success: true, message: "No actionable step for this subscriber" };
      this.mem.lastSent.set(this.rec.txKey(tx, sub), next.actionId);
      if (fresh) await this.rec.newTransaction(sessionId, flow.id, tx, sub, s.npType, "manual");
      const jobId = randomUUID();
      await this.rec.setFlowStatus(tx, sub, "WORKING");
      void this.dispatch(sessionId, s, flow, tx, next.actionId).then(async (sent) => {
        // What was sent is in the transaction before the flow moves on (records are queued as they happen).
        await this.serial("record", async () => {});
        await this.rec.setFlowStatus(tx, sub, "AVAILABLE");
        // A step the workbench sent is done: carry on (the next step may be the workbench's again).
        // One it could not send stays next, for Proceed to try again.
        if (sent) await this.serial(`flow:${tx}`, () => this.act(sessionId, tx, sub)).catch(() => {});
      });
      return { success: true, message: "server is now responding with the mock data", jobIds: [jobId] };
    }
    if (next?.status === "LISTENING" && s.npType === "BAP") this.prepare(flow, tx, next.actionId);
    if (next?.status === "LISTENING" && next.expect && t.sessionId) {
      try {
        await this.rec.expect(sub, flow.id, sessionId, next.actionType);
      } catch (e) {
        throw new NackError((e as Error).message);
      }
      // Testing mode: an issuer session waiting for this one starts sending now.
      const w = this.mem.waiting.get(`${flow.id}|${sub}`);
      if (w) {
        this.mem.waiting.delete(`${flow.id}|${sub}`);
        void this.serial(`flow:${w.tx}`, () => this.act(w.sessionId, w.tx, w.sub)).catch(() => {});
      }
      return { success: true, message: "Mock Service is now listening for the next action" };
    }
    if (status === "WORKING") return { success: false, message: "Flow is already being processed" };
    if (!next) return { success: true, message: "No further action required for the flow" };
    return { success: true, message: "No actionable step for this subscriber" };
  }

  private isWebhook(action: string) {
    return this.o.routes.find((r) => r.action === action)?.kind === "webhook";
  }

  /** Scenario set-up before the participant's step (scenario 6: the quote expires first). */
  private prepare(flow: Flow, tx: string, stepKey: string) {
    const what = setUpBefore(flow, stepKey);
    if (!what || this.mem.prepared.has(`${tx}|${stepKey}`)) return;
    const issuer = this.o.parts().issuer;
    const applicationId = issuer?.applicationIn(tx);
    if (!issuer || !applicationId) return;
    this.mem.prepared.add(`${tx}|${stepKey}`);
    if (what === "expireQuote") issuer.expireQuote(applicationId);
  }

  /** The participant's counterpart: the workbench's issuer, or the participant issuer as the workbench's investor app sees it. */
  private target(s: SessionCache): Counterparty {
    const parts = this.o.parts();
    // As investor app, the workbench sends to the participant issuer; in testing mode that is its own.
    if (s.npType === "BAP" || this.ownParticipant(s.subscriberUrl)) return counterpartyFor(parts);
    const p = parts.participants().find((x) => x.subscriber_url === s.subscriberUrl || (s.subscriberId && x.subscriber_id === s.subscriberId));
    if (!p) throw new Error(`${s.subscriberUrl} is not in the workbench's Registry`);
    return counterpartyFor(parts, p.subscriber_id);
  }

  private async dispatch(_sessionId: string, s: SessionCache, flow: Flow, tx: string, stepKey: string): Promise<boolean> {
    const step = flow.sequence.find((x) => x.key === stepKey);
    if (!step) return false;
    try {
      if (s.npType === "BAP") {
        const issuer = this.o.parts().issuer;
        if (!issuer) throw new Error("the workbench has no issuer of its own");
        await sendIssuerStep(this.target(s), issuer, step, tx);
      } else {
        await sendInvestorStep(this.target(s), this.carryOf(tx), step, tx, flow);
      }
      return true;
    } catch (e) {
      console.error(`[workbench] ${flow.id} ${step.key}: ${(e as Error).message}`);
      return false;
    }
  }

  /** What the engine remembers beyond Redis's records, as plain JSON, kept across a restart (keeper.ts). */
  snapshot(): JsonObject {
    return this.mem.snapshot();
  }

  /** Restores what `snapshot()` wrote. */
  restore(s: JsonObject): void {
    this.mem.restore(s);
  }
}
