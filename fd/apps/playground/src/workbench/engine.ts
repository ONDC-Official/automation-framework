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
import type { RunTarget } from "@ondc-fd/fd-scenarios";
import type { Route } from "@ondc-fd/fd-routes";
import type { PlaygroundParts } from "../scenarios.ts";
import { scenarioTarget } from "../scenarios.ts";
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
  /** The flows' directives, fixed (tests). Otherwise read from FD's build in automation-db (`db`). */
  directives?: Directives;
  /** The clock for idle transactions (tests). */
  now?: () => number;
}

const FLOW_STATUS_TTL = 5 * 60 * 60;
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
const DIRECTIVES_TTL_MS = 60 * 1000;
const EXPECTATION_MS = 5 * 60 * 1000;
/** How long a transaction's records are kept once it goes quiet: the life of the workbench's state in Redis (keeper.ts). */
export const MAX_IDLE_MS = 30 * 24 * 3600 * 1000;

export class WorkbenchEngine {
  private readonly o: EngineOptions;
  /** subscriberUrl → its session, for sessions this engine has seen. */
  private readonly sessions = new Map<string, { sessionId: string; npType: "BAP" | "BPP" }>();
  /** signer subscriber_id → subscriberUrl (GETs carry no context). */
  private readonly urlOfSigner = new Map<string, string>();
  /** subscriberUrl → the transaction it is in now (for messages without a context). */
  private readonly current = new Map<string, string>();
  /** `<applicationId or depositId>::<subscriberUrl>` → transaction (webhooks carry their own transaction_id). */
  private readonly txOfObject = new Map<string, { sub: string; tx: string }>();
  /** transaction → what the workbench's investor app has learnt in that flow. */
  private readonly carry = new Map<string, Carry>();
  /** `<transaction>::<subscriberUrl>` → the workbench step it last sent, so a step that did not move the flow is not re-sent on its own. */
  private readonly lastSent = new Map<string, string>();
  /**
   * Testing mode: `<flowId>|<investor-app session's subscriberUrl>` → an issuer session's flow started
   * before the investor-app session listens for it. Its investor app sends once that session starts the flow.
   */
  private readonly waiting = new Map<string, { sessionId: string; tx: string; sub: string }>();
  /** Scenario set-ups already done (transaction|step). */
  private readonly prepared = new Set<string>();
  /** transaction → when it last saw a message or a step; a transaction idle for MAX_IDLE_MS is forgotten. */
  private readonly touched = new Map<string, number>();
  private readonly queue = new Map<string, Promise<unknown>>();
  private directivesCache?: { at: number; value: Promise<Directives> };

  /** What the engine remembers beyond Redis's records, as plain JSON (format 2), kept across a restart. */
  snapshot(): JsonObject {
    this.prune();
    return structuredClone({
      format: 2,
      sessions: [...this.sessions],
      urlOfSigner: [...this.urlOfSigner],
      current: [...this.current],
      txOfObject: [...this.txOfObject],
      carry: [...this.carry],
      lastSent: [...this.lastSent],
      prepared: [...this.prepared],
      touched: [...this.touched],
    }) as unknown as JsonObject;
  }

  private now(): number {
    return this.o.now ? this.o.now() : Date.now();
  }
  private touch(tx: string): void {
    this.touched.set(tx, this.now());
  }

  /**
   * Forgets what the engine holds for transactions idle longer than MAX_IDLE_MS, the same 30 days
   * the workbench keeps its state in Redis: what the investor app learnt, the steps it last sent,
   * scenario set-ups, and the links from applications and deposits to the flow.
   */
  private prune(): void {
    const cutoff = this.now() - MAX_IDLE_MS;
    for (const [tx, at] of this.touched) {
      if (at >= cutoff) continue;
      this.touched.delete(tx);
      this.carry.delete(tx);
      for (const k of [...this.lastSent.keys()]) if (k.startsWith(`${tx}::`)) this.lastSent.delete(k);
      for (const k of [...this.prepared]) if (k.startsWith(`${tx}|`)) this.prepared.delete(k);
      for (const [k, v] of [...this.txOfObject]) if (v.tx === tx) this.txOfObject.delete(k);
      for (const [k, v] of [...this.current]) if (v === tx) this.current.delete(k);
    }
  }

  /**
   * Restores what `snapshot()` wrote. Refuses a format it does not know. Format 1 kept objects and
   * last-sent steps per transaction only; format 2 per transaction and session (testing mode runs
   * two sessions on one transaction): format 1's objects are re-keyed, its last-sent steps dropped.
   */
  restore(s: JsonObject): void {
    if (s["format"] !== 1 && s["format"] !== 2) throw new Error(`engine state format ${String(s["format"])} is not one this workbench reads`);
    const fill = <V>(m: Map<string, V>, list: unknown) => {
      m.clear();
      for (const [k, v] of (list as [string, V][] | undefined) ?? []) m.set(k, structuredClone(v));
    };
    fill(this.sessions, s["sessions"]);
    fill(this.urlOfSigner, s["urlOfSigner"]);
    fill(this.current, s["current"]);
    const v1 = s["format"] === 1;
    const objects = (s["txOfObject"] as [string, { sub: string; tx: string }][] | undefined) ?? [];
    fill(this.txOfObject, v1 ? objects.map(([id, v]) => [`${id}::${v.sub}`, v]) : objects);
    fill(this.carry, s["carry"]);
    fill(this.lastSent, v1 ? [] : s["lastSent"]);
    this.prepared.clear();
    for (const k of (s["prepared"] as string[] | undefined) ?? []) this.prepared.add(k);
    // A snapshot from before idle times were kept: its transactions count as touched now.
    fill(this.touched, s["touched"]);
    const at = this.now();
    for (const tx of [...this.carry.keys(), ...[...this.txOfObject.values()].map((v) => v.tx), ...this.current.values()]) if (!this.touched.has(tx)) this.touched.set(tx, at);
  }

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

  // ── the flows' directives ─────────────────────────────────────────────────────────────

  /** FD's directives, from the build in automation-db (as the mock service reads a domain's mock config). */
  private directives(domain: string, version: string): Promise<Directives> {
    if (this.o.directives) return Promise.resolve(this.o.directives);
    const db = this.o.db;
    if (!db) return Promise.reject(new HttpError(500, "the FD workbench has no automation-db (FD_WORKBENCH_DB) to read FD's flows from"));
    const c = this.directivesCache;
    if (c && Date.now() - c.at < DIRECTIVES_TTL_MS) return c.value;
    const value = loadDirectives(db, domain, version);
    this.directivesCache = { at: Date.now(), value };
    value.catch(() => (this.directivesCache = undefined));
    return value;
  }

  /** The session's flow `flowId` with each step's directive from FD's build. */
  private async flowOf(s: SessionCache, flowId: string): Promise<Flow | undefined> {
    const f = s.flowConfigs?.[flowId];
    if (!f) return undefined;
    let d: Directives;
    try {
      d = await this.directives(s.domain, s.version);
    } catch (e) {
      throw e instanceof HttpError ? e : new HttpError(500, (e as Error).message);
    }
    const flow = withFlowDirectives(f, d);
    const problems = unplayable(flow);
    if (problems.length) throw new HttpError(500, `the FD workbench cannot play ${flowId}: ${problems.join("; ")}`);
    return flow;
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
    // Most recently active last: sessionAt prefers it among testing-mode sessions.
    this.sessions.delete(s.subscriberUrl);
    this.sessions.set(s.subscriberUrl, { sessionId, npType: s.npType });
    if (s.subscriberId) this.urlOfSigner.set(s.subscriberId, s.subscriberUrl);
    const own = this.ownParticipant(s.subscriberUrl);
    if (own) this.urlOfSigner.set(own.subscriberId, s.subscriberUrl);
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
    const subs = [...this.sessions.keys()];
    const exact = subs.find((sub) => uriWithin(url, sub));
    if (exact) return exact;
    return subs.reverse().find((sub) => {
      const own = this.ownParticipant(sub);
      return own !== undefined && uriWithin(url, own.uri);
    });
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
    if (npType === "BAP") {
      const s = await this.session(sessionId);
      const flow = s ? await this.flowOf(s, flowId) : undefined;
      this.o.parts().issuer?.script(tx, flow ? issuerScript(flow) : {});
    }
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

  /** Whether a session listens at `sub` for `action` starting `flowId` (a live expectation). */
  private async listening(sub: string, flowId: string, action: string): Promise<boolean> {
    const existing = await this.o.redis.getJson<{ activeSessions: Expectation[] }>(sub);
    const now = new Date();
    return (existing?.activeSessions ?? []).some((x) => new Date(x.expireAt) >= now && x.flowId === flowId && x.expectedAction === action);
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
    if (e.direction === "out") return this.sessionAt(e.url);
    // The participant is the other end: the issuer (bpp_uri) when the workbench's investor app receives.
    const field = e.role === "INVESTOR_APP" || e.role === "investor-app" ? "bpp_uri" : "bap_uri";
    const claimed = typeof ctx[field] === "string" ? String(ctx[field]) : undefined;
    if (claimed) return this.sessionAt(claimed);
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
    const linked = [corr["applicationId"], corr["depositId"]].map((v) => (typeof v === "string" ? this.txOfObject.get(`${v}::${sub}`) : undefined)).find((v) => v !== undefined);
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
    this.touch(tx);
    t.latestAction = e.action;
    t.latestTimestamp = timestamp;
    if (!t.messageIds.includes(messageId)) t.messageIds.push(messageId);
    await this.o.redis.setJson(this.txKey(tx, sub), t);
    this.current.set(sub, tx);
    for (const id of [corr["applicationId"], corr["depositId"], obj(obj(answer["message"])["application"])["applicationId"], obj(obj(req["message"])["application"])["applicationId"]]) {
      if (typeof id === "string") this.txOfObject.set(`${id}::${sub}`, { sub, tx });
    }
    if (known.npType === "BPP") learn(this.carryOf(tx), e, true);
    await this.store(t.sessionId ?? known.sessionId, t.flowId, tx, e, req, answer, payloadId, messageId);

    // A message moves the flow on (the mock's manual/:action → actUponFlow, and its own steps' completion).
    if (t.sessionId) void this.serial(`flow:${tx}`, () => this.act(t!.sessionId!, tx!, sub)).catch(() => {});
  }

  /** Whether the flow's next step is the deliberate replay (`retry`) of `action`. */
  private async replayStep(t: TransactionCache, known: { sessionId: string }, tx: string, sub: string, action: string): Promise<boolean> {
    const s = await this.session(t.sessionId ?? known.sessionId);
    const flow = s ? await this.flowOf(s, t.flowId).catch(() => undefined) : undefined;
    if (!flow) return false;
    const next = nextStep(buildFlowMap(t, flow, await this.flowStatus(tx, sub)));
    return next?.actionType === action && flow.sequence.find((x) => x.key === next.actionId)?.scenario?.retry === true;
  }

  /** What the flow says about `e` (judge.ts), against the transaction before it. */
  private async judged(t: TransactionCache, known: { sessionId: string; npType: "BAP" | "BPP" }, e: Exchange) {
    try {
      const s = await this.session(t.sessionId ?? known.sessionId);
      const flow = s ? await this.flowOf(s, t.flowId) : undefined;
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
    let c = this.carry.get(tx);
    if (!c) this.carry.set(tx, (c = newCarry()));
    return c;
  }

  // ── for the session settings (settings.ts) ──────────────────────────────────────────────

  /**
   * The website session a message to the workbench belongs to, found by its participant: the
   * sender's URI in the context (bpp_uri when the workbench's investor app receives, bap_uri
   * otherwise), else the signer (a GET). With the session's settings and the message's transaction.
   */
  async messageSession(receiverRole: string, context: JsonObject | undefined, signer: string | undefined): Promise<{ sessionId: string; settings: SessionSettings; transaction: TransactionCache | null } | undefined> {
    const field = receiverRole === "INVESTOR_APP" ? "bpp_uri" : "bap_uri";
    const claimed = context && typeof context[field] === "string" ? (context[field] as string) : undefined;
    const sub = (claimed ? this.sessionAt(claimed) : undefined) ?? (signer ? this.urlOfSigner.get(signer) : undefined);
    const known = sub ? this.sessions.get(sub) : undefined;
    if (!sub || !known) return undefined;
    const s = await this.session(known.sessionId);
    if (!s) return undefined;
    const tx = context && typeof context["transaction_id"] === "string" ? (context["transaction_id"] as string) : this.current.get(sub);
    const transaction = tx ? await this.o.redis.getJson<TransactionCache>(this.txKey(tx, sub)) : null;
    return { sessionId: known.sessionId, settings: settingsOf(s["sessionDifficulty"]), transaction };
  }

  // ── for the report ─────────────────────────────────────────────────────────────────────

  /** The website's record of session `sessionId`. */
  sessionRecord(sessionId: string): Promise<SessionCache | null> {
    return this.session(sessionId);
  }

  /** Flow `flowId` of a session as the report reads it: the flow (with its directives), its transaction and its state. */
  async flowRecord(s: SessionCache, flowId: string): Promise<{ flow: Flow; tx: string; t: TransactionCache; map: FlowMap } | undefined> {
    const tx = s.flowMap?.[flowId];
    if (!tx) return undefined;
    const t = await this.o.redis.getJson<TransactionCache>(this.txKey(tx, s.subscriberUrl));
    const flow = await this.flowOf(s, flowId);
    if (!t || !flow) return undefined;
    return { flow, tx, t, map: buildFlowMap(t, flow, await this.flowStatus(tx, s.subscriberUrl)) };
  }

  // ── the mock service's part ────────────────────────────────────────────────────────────

  /** GET flows/current-status */
  async currentStatus(sessionId: string, tx: string) {
    const s = await this.session(sessionId);
    if (!s) throw new HttpError(500, `Session not found: ${sessionId}`);
    this.remember(sessionId, s);
    const t = await this.o.redis.getJson<TransactionCache>(this.txKey(tx, s.subscriberUrl));
    if (!t) throw new HttpError(500, `Transaction not found: ${tx}`);
    const flow = await this.flowOf(s, t.flowId);
    if (!flow) throw new HttpError(500, `Flow not found: ${t.flowId}`);
    return buildFlowMap(t, flow, await this.flowStatus(tx, s.subscriberUrl));
  }

  /** POST flows/new */
  async newFlow(b: { session_id?: unknown; flow_id?: unknown; transaction_id?: unknown; inputs?: unknown }): Promise<ActionResponse> {
    if (typeof b.session_id !== "string" || typeof b.flow_id !== "string") throw new NackError("Error starting new flow");
    const s = await this.session(b.session_id);
    if (!s) throw new HttpError(500, `Session not found: ${b.session_id}`);
    // Testing mode pairs a BPP session with the workbench's issuer (seller) and a BAP session with its investor app (buyer).
    const own = this.ownParticipant(s.subscriberUrl);
    if (own && (own.role === "DEPOSIT_ISSUER") !== (s.npType === "BPP")) {
      throw new NackError(`Testing mode: a ${s.npType} session's subscriber URL is the workbench's ${s.npType === "BPP" ? "seller" : "buyer"} endpoint, not ${s.subscriberUrl}`);
    }
    this.remember(b.session_id, s);
    const flow = await this.flowOf(s, b.flow_id);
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
    const flow = await this.flowOf(s, t.flowId);
    if (!flow) throw new NackError("Error proceeding with flow");
    return this.serial(`flow:${b.transaction_id}`, () => this.actOn(b.session_id as string, s, flow, b.transaction_id as string, t, false));
  }

  private async act(sessionId: string, tx: string, sub: string): Promise<ActionResponse | undefined> {
    const s = await this.session(sessionId);
    const t = await this.o.redis.getJson<TransactionCache>(this.txKey(tx, sub));
    if (!s || !t) return undefined;
    const flow = await this.flowOf(s, t.flowId);
    return flow ? this.actOn(sessionId, s, flow, tx, t, false, true) : undefined;
  }

  /** process-flow.ts actOnFlowService, for FD steps (no forms, inputs or extras). */
  private async actOn(sessionId: string, s: SessionCache, flow: Flow, tx: string, t: TransactionCache, fresh: boolean, auto = false): Promise<ActionResponse> {
    const sub = s.subscriberUrl;
    this.touch(tx);
    const status = await this.flowStatus(tx, sub);
    if (status === "SUSPENDED") return { success: false, message: "Flow is suspended, cannot process further" };
    const next = nextStep(buildFlowMap(t, flow, status));
    if (next && DISPATCH.has(next.status) && status === "AVAILABLE") {
      // The workbench's step. As issuer, a callback is answered by the issuer itself; anything else is sent.
      if (s.npType === "BAP" && !this.isWebhook(next.actionType)) return { success: true, message: "server is now responding with the mock data", jobIds: [] };
      // Testing mode: the workbench's investor app starts the flow once the investor-app session runs it too (either tab may start first).
      if (s.npType === "BPP" && t.apiList.length === 0 && this.ownParticipant(sub)) {
        const partner = sub.replace(/\/seller\/?$/, "/buyer");
        if (!(await this.listening(partner, flow.id, next.actionType))) {
          if (fresh) await this.newTransaction(sessionId, flow.id, tx, sub, s.npType, "manual");
          this.waiting.set(`${flow.id}|${partner}`, { sessionId, tx, sub });
          return { success: true, message: `Testing mode: waiting for the investor-app session to start ${flow.id}` };
        }
      }
      // Testing mode: the issuer is the workbench's own, so the step's set-up (scenario 6: the quote expires) is done
      // here, before sending, rather than when the investor-app session reaches it (which may be after the message lands).
      if (s.npType === "BPP" && this.ownParticipant(sub)) this.prepare(flow, tx, next.actionId);
      // Sent already and the flow did not move (refused, or not recognised): Proceed tries again, auto does not.
      if (auto && this.lastSent.get(this.txKey(tx, sub)) === next.actionId) return { success: true, message: "No actionable step for this subscriber" };
      this.lastSent.set(this.txKey(tx, sub), next.actionId);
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
    if (next?.status === "LISTENING" && s.npType === "BAP") this.prepare(flow, tx, next.actionId);
    if (next?.status === "LISTENING" && next.expect && t.sessionId) {
      try {
        await this.expect(sub, flow.id, sessionId, next.actionType);
      } catch (e) {
        throw new NackError((e as Error).message);
      }
      // Testing mode: an issuer session waiting for this one starts sending now.
      const w = this.waiting.get(`${flow.id}|${sub}`);
      if (w) {
        this.waiting.delete(`${flow.id}|${sub}`);
        void this.serial(`flow:${w.tx}`, () => this.act(w.sessionId, w.tx, w.sub)).catch(() => {});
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
  private prepare(flow: Flow, tx: string, stepKey: string) {
    const what = setUpBefore(flow, stepKey);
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
    // As investor app, the workbench sends to the participant issuer; in testing mode that is its own.
    if (s.npType === "BAP" || this.ownParticipant(s.subscriberUrl)) return scenarioTarget(parts);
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
