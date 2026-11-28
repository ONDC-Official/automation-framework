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
 *                        mock's mapper and dispatch rules (mapper.ts). The workbench's own steps
 *                        are sent by its FD counterparty: as issuer, the simulator answers by
 *                        itself; as investor app, each request is built with the coverage
 *                        journey's builders (fd-scenarios Kit), carrying the flow's transaction_id.
 */
import { randomUUID } from "node:crypto";
import type { Evidence, Exchange, JsonObject } from "@ondc-fd/fd-edge";
import { uriWithin } from "@ondc-fd/fd-edge";
import { Kit } from "@ondc-fd/fd-scenarios";
import type { RunTarget } from "@ondc-fd/fd-scenarios";
import type { Route } from "@ondc-fd/fd-routes";
import type { PlaygroundParts } from "../scenarios.ts";
import { scenarioTarget } from "../scenarios.ts";
import type { Flow } from "./flows.ts";
import { fdFlows } from "./flows.ts";
import type { ApiData, FlowStatus, TransactionCache } from "./mapper.ts";
import { buildFlowMap, DISPATCH, nextStep } from "./mapper.ts";
import type { RedisClient } from "./redis.ts";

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

/** What the investor-app side carries across a session's flows (the booked deposit, consents). */
interface Carry {
  quote?: JsonObject;
  applicationId?: string;
  version: number;
  resumeToken?: string;
  consents: Record<string, string>;
  depositId?: string;
  deposit?: JsonObject;
  servicingRequestId?: string;
  grievanceId?: string;
  documentId?: string;
}

export class WorkbenchEngine {
  readonly flows: Flow[];
  private readonly o: EngineOptions;
  /** subscriberUrl → its session, for sessions this engine has seen. */
  private readonly sessions = new Map<string, { sessionId: string; npType: "BAP" | "BPP" }>();
  /** signer subscriber_id → subscriberUrl (GETs carry no context). */
  private readonly urlOfSigner = new Map<string, string>();
  /** subscriberUrl → the transaction it is in now (for messages without a context). */
  private readonly current = new Map<string, string>();
  /** applicationId / depositId → transaction (webhooks carry their own transaction_id). */
  private readonly txOfObject = new Map<string, { sub: string; tx: string }>();
  /** sessionId → what the workbench's investor app carries between flows. */
  private readonly carry = new Map<string, Carry>();
  private readonly queue = new Map<string, Promise<unknown>>();

  constructor(o: EngineOptions) {
    this.o = o;
    this.flows = fdFlows(o.routes);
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
    const claimed = typeof ctx[e.role === "investor-app" ? "bpp_uri" : "bap_uri"] === "string" ? String(ctx[e.role === "investor-app" ? "bpp_uri" : "bap_uri"]) : undefined;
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
    if (!t && linked) {
      // A webhook carries its own transaction_id: it belongs to the flow its application or deposit is in.
      tx = linked.tx;
      t = await this.o.redis.getJson<TransactionCache>(this.txKey(tx, sub));
    }
    if (!t && !isObj(req["context"])) {
      tx = this.current.get(sub);
      t = tx ? await this.o.redis.getJson<TransactionCache>(this.txKey(tx, sub)) : null;
    }
    if (!t && tx && e.direction === "in") {
      // The participant starts a flow: the request the waiting flow expects.
      const hit = await this.takeExpectation(sub, e.action);
      if (hit) t = await this.newTransaction(hit.sessionId, hit.flowId, tx, sub, known.npType, "default");
    }
    if (!t || !tx) return;

    const payloadId = randomUUID();
    const answer = parse(e.responseBody);
    const response: unknown = e.responseBody ? (Object.keys(answer).length ? answer : e.responseBody) : { status: e.status, error: e.error ?? null };
    const timestamp = typeof ctx["timestamp"] === "string" ? (ctx["timestamp"] as string) : e.at;
    const messageId = typeof ctx["message_id"] === "string" ? (ctx["message_id"] as string) : (e.messageId ?? `${e.method} ${e.url} ${e.seq}`);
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
    this.learn(t.sessionId, e, req, answer);
    await this.store(t.sessionId ?? known.sessionId, t.flowId, tx, e, req, answer, payloadId, messageId);

    // A message from the participant moves the flow on (the mock's manual/:action → actUponFlow).
    if (e.direction === "in" && t.sessionId) void this.serial(`flow:${tx}`, () => this.act(t!.sessionId!, tx!, sub)).catch(() => {});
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

  /** What the workbench's investor app needs from the participant's answers, carried across flows. */
  private learn(sessionId: string | undefined, e: Exchange, req: JsonObject, answer: JsonObject) {
    if (!sessionId) return;
    const c = this.carryOf(sessionId);
    const m = e.direction === "in" ? obj(req["message"]) : obj(answer["message"]);
    const app = obj(m["application"]);
    if (typeof app["version"] === "number") c.version = app["version"] as number;
    if (typeof app["resumeToken"] === "string") c.resumeToken = app["resumeToken"] as string;
    if (isObj(m["deposit"]) && typeof m["deposit"]["depositId"] === "string") {
      c.deposit = m["deposit"];
      c.depositId = m["deposit"]["depositId"] as string;
    }
    if (Array.isArray(m["documents"]) && isObj(m["documents"][0])) c.documentId = String((m["documents"][0] as JsonObject)["documentId"]);
  }
  private carryOf(sessionId: string): Carry {
    let c = this.carry.get(sessionId);
    if (!c) this.carry.set(sessionId, (c = { version: 1, consents: {} }));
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
    const flow = s.flowConfigs[t.flowId] ?? this.flows.find((f) => f.id === t.flowId);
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
    return flow ? this.actOn(sessionId, s, flow, tx, t, false) : undefined;
  }

  /** process-flow.ts actOnFlowService, for FD steps (no forms, inputs or extras). */
  private async actOn(sessionId: string, s: SessionCache, flow: Flow, tx: string, t: TransactionCache, fresh: boolean): Promise<ActionResponse> {
    const sub = s.subscriberUrl;
    const status = await this.flowStatus(tx, sub);
    if (status === "SUSPENDED") return { success: false, message: "Flow is suspended, cannot process further" };
    const next = nextStep(buildFlowMap(t, flow, status));
    if (next && DISPATCH.has(next.status) && status === "AVAILABLE") {
      // The workbench's step. As issuer its simulator answers by itself; as investor app, send it.
      if (s.npType === "BAP") return { success: true, message: "server is now responding with the mock data", jobIds: [] };
      if (fresh) await this.newTransaction(sessionId, flow.id, tx, sub, s.npType, "manual");
      const jobId = randomUUID();
      await this.setFlowStatus(tx, sub, "WORKING");
      void this.dispatch(sessionId, s, flow, tx, next.actionId).finally(async () => {
        await this.setFlowStatus(tx, sub, "AVAILABLE");
        // A request the workbench sent is done: carry on (the next step may be the workbench's again).
        await this.serial(`flow:${tx}`, () => this.act(sessionId, tx, sub)).catch(() => {});
      });
      return { success: true, message: "server is now responding with the mock data", jobIds: [jobId] };
    }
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

  // ── the workbench's investor app, step by step ─────────────────────────────────────────

  private target(s: SessionCache): RunTarget {
    const parts = this.o.parts();
    const p = parts.participants().find((x) => x.subscriber_url === s.subscriberUrl || (s.subscriberId && x.subscriber_id === s.subscriberId));
    if (!p) throw new Error(`${s.subscriberUrl} is not in the workbench's Registry`);
    return scenarioTarget(parts, p.subscriber_id);
  }

  private async dispatch(sessionId: string, s: SessionCache, flow: Flow, tx: string, stepKey: string): Promise<void> {
    const step = flow.sequence.find((x) => x.key === stepKey);
    if (!step) return;
    const target = this.target(s);
    const k = new FlowKit(target, tx);
    const c = this.carryOf(sessionId);
    const pan = "ZZZPZ9999Z";
    const sim = target.simulator;
    const m = (body: JsonObject) => body["message"] as JsonObject;
    const needDeposit = () => {
      if (!c.depositId) throw new Error("no deposit booked in this session yet: run the Booking flow first");
      return c.depositId;
    };
    const purposeOf: Record<string, string> = { consent_grant_eligibility: "ELIGIBILITY_CHECK", consent_grant_kyc: "KYC", consent_grant_booking: "DEPOSIT_BOOKING", consent_grant_servicing: "SERVICING" };
    const guarded = (action: string, change: (msg: JsonObject) => void = () => {}) => {
      const body = k.onApplication(action, c.applicationId!, c.quote!, c.version);
      change(m(body));
      return k.send(action, body, { params: { applicationId: c.applicationId! } });
    };

    switch (step.type) {
      case "quote_request": {
        const { quote } = await k.quote();
        c.quote = quote;
        break;
      }
      case "quote_read":
        await k.send("quote_read", {}, { params: { quoteId: String(c.quote?.["quoteId"]) } });
        break;
      case "consent_grant": {
        const purpose = purposeOf[step.key] ?? "DEPOSIT_BOOKING";
        const g = await k.grant(c.applicationId ?? `APP-SW-${randomUUID().slice(0, 8)}`, purpose);
        c.consents[purpose] = g.consentId;
        break;
      }
      case "application_create": {
        const applicationId = `APP-SC-${randomUUID().slice(0, 8).toUpperCase()}`;
        const body = sim.compose("application_create", { applicationId, quoteId: String(c.quote?.["quoteId"]) });
        const app = obj(m(body)["application"]);
        app["depositTerms"] = { ...obj(app["depositTerms"]), principal: structuredClone(c.quote!["requestedAmount"]!), tenure: structuredClone(c.quote!["tenure"]!), payoutFrequency: c.quote!["payoutFrequency"]! };
        c.applicationId = applicationId;
        c.version = 1;
        this.txOfObject.set(applicationId, { sub: s.subscriberUrl, tx });
        await k.send("application_create", body);
        break;
      }
      case "application_read":
        await k.send("application_read", {}, { params: { applicationId: c.applicationId! } });
        break;
      case "application_resume": {
        const body = sim.compose("application_resume", { applicationId: c.applicationId! });
        m(body)["resumeToken"] = c.resumeToken ?? "";
        await k.send("application_resume", body, { params: { applicationId: c.applicationId! } });
        break;
      }
      case "eligibility_check":
        await guarded("eligibility_check", (msg) => Object.assign(msg, { consentId: c.consents["ELIGIBILITY_CHECK"], identifiers: [{ type: "PAN", value: pan }] }));
        break;
      case "party_submit":
      case "kyc_initiate":
      case "kyc_assertion_submit":
      case "account_link":
      case "nominee_register":
      case "application_confirm":
      case "payment_instruct":
      case "application_cancel":
        await guarded(step.type);
        break;
      case "payment_report":
        await guarded("payment_report", (msg) => {
          msg["paymentInstructionId"] = "PAY-SW-REPORT";
        });
        break;
      case "kyc_status_read": {
        const body = sim.compose("kyc_status_read");
        Object.assign(m(body), { consentId: c.consents["KYC"], identifiers: [{ type: "PAN", value: pan }] });
        await k.send("kyc_status_read", body, { params: { issuerSubscriberId: target.issuer.subscriberId } });
        break;
      }
      case "payment_read":
        await k.send("payment_read", {}, { params: { applicationId: c.applicationId! } });
        break;
      case "deposit_read":
      case "deposit_accrual_read":
      case "deposit_events_read":
      case "document_list":
        await k.send(step.type, {}, { params: { depositId: needDeposit() } });
        break;
      case "document_read":
        if (!c.documentId) throw new Error("no document listed yet");
        await k.send("document_read", {}, { params: { documentId: c.documentId } });
        break;
      case "portfolio_query": {
        const body = sim.compose("portfolio_query");
        Object.assign(m(body), { consentId: c.consents["SERVICING"], identifiers: [{ type: "PAN", value: pan }] });
        await k.send("portfolio_query", body);
        break;
      }
      case "servicing_request_preview": {
        const d = c.deposit ?? {};
        const from = Date.parse(`${String(d["valueDate"])}T00:00:00Z`);
        const to = Date.parse(`${String(d["maturityDate"])}T00:00:00Z`);
        const date = Number.isFinite(from) && Number.isFinite(to) && to > from ? new Date(from + Math.floor((to - from) / 86_400_000 / 2) * 86_400_000).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
        await k.preview(needDeposit(), { requestType: "PREMATURE_FULL_WITHDRAWAL", requestedEffectiveDate: date });
        break;
      }
      case "servicing_request_create": {
        const depositId = needDeposit();
        const body = sim.compose("servicing_request_create", { depositId });
        c.servicingRequestId = `SRQ-SW-${randomUUID().slice(0, 8).toUpperCase()}`;
        Object.assign(obj(m(body)["servicingRequest"]), { depositId, servicingRequestId: c.servicingRequestId });
        await k.send("servicing_request_create", body, { params: { depositId } });
        break;
      }
      case "servicing_request_read":
        await k.send("servicing_request_read", {}, { params: { servicingRequestId: c.servicingRequestId ?? "" } });
        break;
      case "consent_withdraw": {
        const id = c.consents["DEPOSIT_BOOKING"] ?? "";
        await k.send("consent_withdraw", sim.compose("consent_withdraw", { consentId: id }), { params: { consentId: id } });
        break;
      }
      case "grievance_raise": {
        c.grievanceId = `GRV-SW-${randomUUID().slice(0, 8).toUpperCase()}`;
        const body = sim.compose("grievance_raise");
        Object.assign(obj(m(body)["grievance"]), { grievanceId: c.grievanceId, raisedAgainst: target.issuer.subscriberId, raisedBy: target.edge.identity("INVESTOR_APP").subscriberId, subjectType: c.depositId ? "DEPOSIT" : "APPLICATION", subjectRef: c.depositId ?? c.applicationId ?? "" });
        await k.send("grievance_raise", body);
        break;
      }
      case "grievance_read":
        await k.send("grievance_read", {}, { params: { grievanceId: c.grievanceId ?? "" } });
        break;
      case "grievance_update":
        await k.send("grievance_update", sim.compose("grievance_update", { grievanceId: c.grievanceId ?? "" }), { params: { grievanceId: c.grievanceId ?? "" } });
        break;
      case "sla_escalation": {
        const body = sim.compose("sla_escalation");
        Object.assign(m(body), { subjectType: "GRIEVANCE", subjectRef: c.grievanceId ?? "" });
        await k.send("sla_escalation", body);
        break;
      }
      default:
        throw new Error(`the workbench's investor app does not send ${step.type}`);
    }
  }
}

/** The coverage journey's builders, every message carrying the flow's transaction_id. */
class FlowKit extends Kit {
  private readonly tx: string;
  constructor(t: RunTarget, tx: string) {
    super(t, t.evidence.since(0).at(-1)?.seq ?? 0);
    this.tx = tx;
  }
  override send(action: string, body: JsonObject, opts: Parameters<Kit["send"]>[2] = {}) {
    if (Object.keys(body).length > 0) body["context"] = { ...obj(body["context"]), transaction_id: this.tx };
    return super.send(action, body, opts);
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
