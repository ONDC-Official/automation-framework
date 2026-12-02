/**
 * The records the website reads in Redis, written as a Beckn domain's services write them: the
 * session, each transaction (its apiList), flow status, and the expectation a participant's first
 * request binds to.
 */
import { issuerScript } from "./directives.ts";
import type { EngineOptions, Expectation, SessionCache } from "./engine.ts";
import { EXPECTATION_MS, FLOW_STATUS_TTL } from "./constants.ts";
import type { FlowStatus, TransactionCache } from "./mapper.ts";
import type { EngineMemory } from "./memory.ts";
import type { FlowSource } from "./flow-source.ts";

export class SessionRecords {
  private readonly o: Pick<EngineOptions, "redis" | "parts">;
  private readonly mem: EngineMemory;
  private readonly flows: FlowSource;
  constructor(o: Pick<EngineOptions, "redis" | "parts">, mem: EngineMemory, flows: FlowSource) {
    this.o = o;
    this.mem = mem;
    this.flows = flows;
  }

  session(sessionId: string) {
    return this.o.redis.getJson<SessionCache>(sessionId);
  }

  txKey = (tx: string, sub: string) => `${tx}::${sub}`;

  async flowStatus(tx: string, sub: string): Promise<FlowStatus> {
    try {
      const v = await this.o.redis.getJson<{ status: FlowStatus }>(`FLOW_STATUS_${tx}::${sub}`);
      return v?.status ?? "AVAILABLE";
    } catch {
      return "AVAILABLE";
    }
  }

  setFlowStatus(tx: string, sub: string, status: FlowStatus) {
    return this.o.redis.setJson(`FLOW_STATUS_${tx}::${sub}`, { status }, FLOW_STATUS_TTL);
  }

  /** The session gains a transaction for a flow (api-service's part). */
  async bind(sessionId: string, flowId: string, tx: string) {
    const s = await this.session(sessionId);
    if (!s) return;
    s.flowMap = { ...(s.flowMap ?? {}), [flowId]: tx };
    if (!s.transactionIds.includes(tx)) s.transactionIds.push(tx);
    const ttl = 3600 * 24 * 4;
    await this.o.redis.setJson(sessionId, s, ttl);
  }

  async newTransaction(sessionId: string, flowId: string, tx: string, sub: string, npType: "BAP" | "BPP", type: "default" | "manual") {
    const t: TransactionCache = { sessionId, flowId, latestAction: "", latestTimestamp: "", type, subscriberType: npType, messageIds: [], apiList: [] };
    await this.o.redis.setJson(this.txKey(tx, sub), t);
    await this.bind(sessionId, flowId, tx);
    this.mem.current.set(sub, tx);
    // The participant is the investor app: the workbench's issuer sends this flow's issuer-initiated steps when it reaches them.
    if (npType === "BAP") {
      const s = await this.session(sessionId);
      const flow = s ? await this.flows.flowOf(s, flowId) : undefined;
      this.o.parts().issuer?.script(tx, flow ? issuerScript(flow) : {});
    }
    return t;
  }

  /** createExpectation (workbench-cache.ts): the participant's next request starts this flow. */
  async expect(sub: string, flowId: string, sessionId: string, action: string) {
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
  async listening(sub: string, flowId: string, action: string): Promise<boolean> {
    const existing = await this.o.redis.getJson<{ activeSessions: Expectation[] }>(sub);
    const now = new Date();
    return (existing?.activeSessions ?? []).some((x) => new Date(x.expireAt) >= now && x.flowId === flowId && x.expectedAction === action);
  }

  /** The expectation an incoming request from `sub` fulfils, removed. */
  async takeExpectation(sub: string, action: string): Promise<Expectation | undefined> {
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
}
