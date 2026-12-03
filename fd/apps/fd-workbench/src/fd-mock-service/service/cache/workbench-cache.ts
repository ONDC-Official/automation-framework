/**
 * The website's records the FD workbench reads and writes, in the shared Redis, as the Beckn
 * services keep them (the mock service's service/cache/workbench-cache.ts):
 *
 *   <sessionId>                            the session (written by the website's backend; flowMap and
 *                                          transactionIds updated here)
 *   <txId>::<subscriberUrl>                a transaction: its flow, its apiList
 *   FLOW_STATUS_<txId>::<subscriberUrl>    AVAILABLE / WORKING / SUSPENDED
 *   <subscriberUrl>                        expectations: the participant's next request starts a flow
 *
 * Plus which session a URL belongs to (WorkbenchMemory), including the website's testing mode.
 */
import type { Identity } from "@ondc-fd/fd-transport";
import { uriWithin } from "@ondc-fd/fd-transport";
import type { Role } from "@ondc-fd/fd-routes";
import type { RedisCache } from "../../../cache/redis-cache.ts";
import type { FlowConfig as Flow } from "../../types/flow-types.ts";
import type { FlowStatus, TransactionCache } from "../../types/cache-types.ts";
import type { WorkbenchMemory } from "./workbench-memory.ts";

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

const FLOW_STATUS_TTL = 5 * 60 * 60;
const SESSION_TTL = 3600 * 24 * 4;
const EXPECTATION_MS = 5 * 60 * 1000;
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

export class WorkbenchCache {
  private readonly redis: RedisCache;
  private readonly memory: WorkbenchMemory;
  private readonly identities: () => Record<Role, Identity>;

  constructor(redis: RedisCache, memory: WorkbenchMemory, identities: () => Record<Role, Identity>) {
    this.redis = redis;
    this.memory = memory;
    this.identities = identities;
  }

  // ── records ───────────────────────────────────────────────────────────────────────────

  session(sessionId: string): Promise<SessionCache | null> {
    return this.redis.getJson<SessionCache>(sessionId);
  }

  txKey(tx: string, sub: string): string {
    return `${tx}::${sub}`;
  }

  transaction(tx: string, sub: string): Promise<TransactionCache | null> {
    return this.redis.getJson<TransactionCache>(this.txKey(tx, sub));
  }

  saveTransaction(tx: string, sub: string, t: TransactionCache): Promise<void> {
    return this.redis.setJson(this.txKey(tx, sub), t);
  }

  async flowStatus(tx: string, sub: string): Promise<FlowStatus> {
    try {
      const v = await this.redis.getJson<{ status: FlowStatus }>(`FLOW_STATUS_${tx}::${sub}`);
      return v?.status ?? "AVAILABLE";
    } catch {
      return "AVAILABLE";
    }
  }

  setFlowStatus(tx: string, sub: string, status: FlowStatus): Promise<void> {
    return this.redis.setJson(`FLOW_STATUS_${tx}::${sub}`, { status }, FLOW_STATUS_TTL);
  }

  /** The session gains a transaction for a flow (api-service's part). */
  async bind(sessionId: string, flowId: string, tx: string): Promise<void> {
    const s = await this.session(sessionId);
    if (!s) return;
    s.flowMap = { ...(s.flowMap ?? {}), [flowId]: tx };
    if (!s.transactionIds.includes(tx)) s.transactionIds.push(tx);
    await this.redis.setJson(sessionId, s, SESSION_TTL);
  }

  /** A new transaction record for the flow, bound to the session, and the participant's current transaction. */
  async createTransaction(sessionId: string, flowId: string, tx: string, sub: string, npType: "BAP" | "BPP", type: "default" | "manual"): Promise<TransactionCache> {
    const t: TransactionCache = { sessionId, flowId, latestAction: "", latestTimestamp: "", type, subscriberType: npType, messageIds: [], apiList: [] };
    await this.saveTransaction(tx, sub, t);
    await this.bind(sessionId, flowId, tx);
    this.memory.current.set(sub, tx);
    return t;
  }

  // ── expectations (workbench-cache.ts createExpectation) ─────────────────────────────

  /** createExpectation (workbench-cache.ts): the participant's next request starts this flow. */
  async expect(sub: string, flowId: string, sessionId: string, action: string): Promise<void> {
    const existing = (await this.redis.getJson<{ activeSessions: Expectation[] }>(sub)) ?? { activeSessions: [] };
    const now = new Date();
    existing.activeSessions = existing.activeSessions.filter((x) => {
      if (new Date(x.expireAt) < now) return false;
      if (x.sessionId === sessionId) throw new Error(`Failed to create expectation: Expectation already exists for sessionId: ${sessionId} and flowId: ${flowId}`);
      if (x.expectedAction === action) throw new Error(`Failed to create expectation: Expectation already exists for the action: ${action}`);
      return true;
    });
    existing.activeSessions.push({ sessionId, flowId, expectedAction: action, expireAt: new Date(Date.now() + EXPECTATION_MS).toISOString() });
    await this.redis.setJson(sub, existing);
  }

  /** Whether a session listens at `sub` for `action` starting `flowId` (a live expectation). */
  async listening(sub: string, flowId: string, action: string): Promise<boolean> {
    const existing = await this.redis.getJson<{ activeSessions: Expectation[] }>(sub);
    const now = new Date();
    return (existing?.activeSessions ?? []).some((x) => new Date(x.expireAt) >= now && x.flowId === flowId && x.expectedAction === action);
  }

  /** The expectation an incoming request from `sub` fulfils, removed. */
  async takeExpectation(sub: string, action: string): Promise<Expectation | undefined> {
    const existing = await this.redis.getJson<{ activeSessions: Expectation[] }>(sub);
    if (!existing) return undefined;
    const now = new Date();
    const live = existing.activeSessions.filter((x) => new Date(x.expireAt) >= now);
    const hit = live.find((x) => x.expectedAction === action);
    if (!hit) return undefined;
    existing.activeSessions = live.filter((x) => x !== hit);
    await this.redis.setJson(sub, existing);
    return hit;
  }

  // ── which session a URL belongs to ────────────────────────────────────────────────────

  remember(sessionId: string, s: SessionCache): void {
    const m = this.memory;
    // Most recently active last: sessionAt prefers it among testing-mode sessions.
    m.sessions.delete(s.subscriberUrl);
    m.sessions.set(s.subscriberUrl, { sessionId, npType: s.npType });
    if (s.subscriberId) m.urlOfSigner.set(s.subscriberId, s.subscriberUrl);
    const own = this.ownParticipant(s.subscriberUrl);
    if (own) m.urlOfSigner.set(own.subscriberId, s.subscriberUrl);
  }

  /** In testing mode, the session's participant is the workbench's own: `seller` its issuer, `buyer` its investor app. */
  ownParticipant(sub: string): Identity | undefined {
    const m = TESTING_MODE.exec(pathOf(sub));
    if (!m) return undefined;
    return this.identities()[m[1] === "seller" ? "DEPOSIT_ISSUER" : "INVESTOR_APP"];
  }

  /**
   * The session whose participant is at `url`: its subscriber URL, or in testing mode the workbench's own part it names.
   * Testing-mode sessions on another origin (the website's VITE_BASE_URL changed) stay remembered, and all of them name
   * the same own part, so the most recently active one is taken, not the first ever seen.
   */
  sessionAt(url: string): string | undefined {
    const subs = [...this.memory.sessions.keys()];
    const exact = subs.find((sub) => uriWithin(url, sub));
    if (exact) return exact;
    return subs.reverse().find((sub) => {
      const own = this.ownParticipant(sub);
      return own !== undefined && uriWithin(url, own.uri);
    });
  }
}
