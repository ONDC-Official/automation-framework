/**
 * The mock service's part of FD on the Beckn workbench (the mock's service/flows/process-flow.ts):
 * POST flows/new, POST flows/proceed, GET flows/current-status, with the mock's mapper and dispatch
 * rules (flow-mapper.ts), over the session's flows (the FD build's, from the config service, as for
 * any domain). The workbench's own steps are sent by its FD counterparty (generate/): as investor
 * app, each request; as issuer, the webhooks the flow names (its callbacks the issuer answers by
 * itself). Recording the messages is the api-service's part (fd-api-service/recorder.ts), which
 * calls `act` after each record so the flow moves on.
 */
import { randomUUID } from "node:crypto";
import type { RunTarget } from "@ondc-fd/fd-scenarios";
import type { Route } from "@ondc-fd/fd-routes";
import type { WorkbenchParts } from "../../../workbench-parts.ts";
import { runTarget } from "../../../workbench-parts.ts";
import type { SerialQueue } from "../../../utils/serial-queue.ts";
import { HttpError, NackError } from "../../errors/custom-errors.ts";
import type { FlowConfig as Flow } from "../../types/flow-types.ts";
import type { SessionCache, WorkbenchCache } from "../cache/workbench-cache.ts";
import type { WorkbenchMemory } from "../cache/workbench-memory.ts";
import { sendInvestorStep } from "../generate/send-investor-step.ts";
import { sendIssuerStep } from "../generate/send-issuer-step.ts";
import { issuerScript, setUpBefore } from "./directives.ts";
import type { FlowLoader } from "./flow-loader.ts";
import type { FlowMap } from "../../types/mapped-flow-types.ts";
import type { TransactionCache } from "../../types/cache-types.ts";
import { buildFlowMap } from "./mapper/flow-map-builder.ts";
import { DISPATCH, nextStep } from "./flow-mapper.ts";

export interface ActionResponse {
  success: boolean;
  message: string;
  jobIds?: string[];
  inputs?: unknown;
}

export interface FlowProcessorOptions {
  cache: WorkbenchCache;
  memory: WorkbenchMemory;
  flows: FlowLoader;
  queue: SerialQueue;
  parts: () => WorkbenchParts;
  routes: Route[];
}

export class FlowProcessor {
  private readonly o: FlowProcessorOptions;
  /**
   * Testing mode: `<flowId>|<investor-app session's subscriberUrl>` → an issuer session's flow started
   * before the investor-app session listens for it. Its investor app sends once that session starts the flow.
   */
  private readonly waiting = new Map<string, { sessionId: string; tx: string; sub: string }>();

  constructor(o: FlowProcessorOptions) {
    this.o = o;
  }

  /**
   * A new transaction for the flow (cache.createTransaction). When the participant is the investor
   * app, the workbench's issuer sends this flow's issuer-initiated steps when it reaches them (P-14).
   */
  async startTransaction(sessionId: string, flowId: string, tx: string, sub: string, npType: "BAP" | "BPP", type: "default" | "manual"): Promise<TransactionCache> {
    const t = await this.o.cache.createTransaction(sessionId, flowId, tx, sub, npType, type);
    if (npType === "BAP") {
      const s = await this.o.cache.session(sessionId);
      const flow = s ? await this.o.flows.flowOf(s, flowId) : undefined;
      this.o.parts().issuer?.script(tx, flow ? issuerScript(flow) : {});
    }
    return t;
  }

  // ── for the report ─────────────────────────────────────────────────────────────────────

  /** The website's record of session `sessionId`. */
  sessionRecord(sessionId: string): Promise<SessionCache | null> {
    return this.o.cache.session(sessionId);
  }

  /** Flow `flowId` of a session as the report reads it: the flow (with its directives), its transaction and its state. */
  async flowRecord(s: SessionCache, flowId: string): Promise<{ flow: Flow; tx: string; t: TransactionCache; map: FlowMap } | undefined> {
    const tx = s.flowMap?.[flowId];
    if (!tx) return undefined;
    const t = await this.o.cache.transaction(tx, s.subscriberUrl);
    const flow = await this.o.flows.flowOf(s, flowId);
    if (!t || !flow) return undefined;
    return { flow, tx, t, map: buildFlowMap(t, flow, await this.o.cache.flowStatus(tx, s.subscriberUrl)) };
  }

  // ── the mock service's part ────────────────────────────────────────────────────────────

  /** GET flows/current-status */
  async currentStatus(sessionId: string, tx: string) {
    const s = await this.o.cache.session(sessionId);
    if (!s) throw new HttpError(500, `Session not found: ${sessionId}`);
    this.o.cache.remember(sessionId, s);
    const t = await this.o.cache.transaction(tx, s.subscriberUrl);
    if (!t) throw new HttpError(500, `Transaction not found: ${tx}`);
    const flow = await this.o.flows.flowOf(s, t.flowId);
    if (!flow) throw new HttpError(500, `Flow not found: ${t.flowId}`);
    return buildFlowMap(t, flow, await this.o.cache.flowStatus(tx, s.subscriberUrl));
  }

  /** POST flows/new */
  async newFlow(b: { session_id?: unknown; flow_id?: unknown; transaction_id?: unknown; inputs?: unknown }): Promise<ActionResponse> {
    if (typeof b.session_id !== "string" || typeof b.flow_id !== "string") throw new NackError("Error starting new flow");
    const s = await this.o.cache.session(b.session_id);
    if (!s) throw new HttpError(500, `Session not found: ${b.session_id}`);
    // Testing mode pairs a BPP session with the workbench's issuer (seller) and a BAP session with its investor app (buyer).
    const own = this.o.cache.ownParticipant(s.subscriberUrl);
    if (own && (own.role === "DEPOSIT_ISSUER") !== (s.npType === "BPP")) {
      throw new NackError(`Testing mode: a ${s.npType} session's subscriber URL is the workbench's ${s.npType === "BPP" ? "seller" : "buyer"} endpoint, not ${s.subscriberUrl}`);
    }
    this.o.cache.remember(b.session_id, s);
    const flow = await this.o.flows.flowOf(s, b.flow_id);
    if (!flow) throw new NackError("Error starting new flow");
    const tx = typeof b.transaction_id === "string" ? b.transaction_id : randomUUID();
    const t: TransactionCache = { sessionId: b.session_id, flowId: b.flow_id, latestAction: "", latestTimestamp: "", type: "manual", subscriberType: s.npType, messageIds: [], apiList: [] };
    return this.o.queue.run(`flow:${tx}`, () => this.actOn(b.session_id as string, s, flow, tx, t, true));
  }

  /** POST flows/proceed */
  async proceed(b: { session_id?: unknown; transaction_id?: unknown; inputs?: unknown }): Promise<ActionResponse> {
    if (typeof b.session_id !== "string" || typeof b.transaction_id !== "string") throw new NackError("Error proceeding with flow");
    const s = await this.o.cache.session(b.session_id);
    if (!s) throw new HttpError(500, `Session not found: ${b.session_id}`);
    this.o.cache.remember(b.session_id, s);
    const t = await this.o.cache.transaction(b.transaction_id, s.subscriberUrl);
    if (!t) throw new HttpError(500, `Transaction not found: ${b.transaction_id}`);
    const flow = await this.o.flows.flowOf(s, t.flowId);
    if (!flow) throw new NackError("Error proceeding with flow");
    return this.o.queue.run(`flow:${b.transaction_id}`, () => this.actOn(b.session_id as string, s, flow, b.transaction_id as string, t, false));
  }

  /** Moves the flow on after a message (the mock's manual/:action → actUponFlow, and its own steps' completion). */
  async act(sessionId: string, tx: string, sub: string): Promise<ActionResponse | undefined> {
    const s = await this.o.cache.session(sessionId);
    const t = await this.o.cache.transaction(tx, sub);
    if (!s || !t) return undefined;
    const flow = await this.o.flows.flowOf(s, t.flowId);
    return flow ? this.actOn(sessionId, s, flow, tx, t, false, true) : undefined;
  }

  /** process-flow.ts actOnFlowService, for FD steps (no forms, inputs or extras). */
  private async actOn(sessionId: string, s: SessionCache, flow: Flow, tx: string, t: TransactionCache, fresh: boolean, auto = false): Promise<ActionResponse> {
    const { cache, memory, queue } = this.o;
    const sub = s.subscriberUrl;
    memory.touch(tx);
    const status = await cache.flowStatus(tx, sub);
    if (status === "SUSPENDED") return { success: false, message: "Flow is suspended, cannot process further" };
    const next = nextStep(buildFlowMap(t, flow, status));
    if (next && DISPATCH.has(next.status) && status === "AVAILABLE") {
      // The workbench's step. As issuer, a callback is answered by the issuer itself; anything else is sent.
      if (s.npType === "BAP" && !this.isWebhook(next.actionType)) return { success: true, message: "server is now responding with the mock data", jobIds: [] };
      // Testing mode: the workbench's investor app starts the flow once the investor-app session runs it too (either tab may start first).
      if (s.npType === "BPP" && t.apiList.length === 0 && cache.ownParticipant(sub)) {
        const partner = sub.replace(/\/seller\/?$/, "/buyer");
        if (!(await cache.listening(partner, flow.id, next.actionType))) {
          if (fresh) await this.startTransaction(sessionId, flow.id, tx, sub, s.npType, "manual");
          this.waiting.set(`${flow.id}|${partner}`, { sessionId, tx, sub });
          return { success: true, message: `Testing mode: waiting for the investor-app session to start ${flow.id}` };
        }
      }
      // Testing mode: the issuer is the workbench's own, so the step's set-up (scenario 6: the quote expires) is done
      // here, before sending, rather than when the investor-app session reaches it (which may be after the message lands).
      if (s.npType === "BPP" && cache.ownParticipant(sub)) this.prepare(flow, tx, next.actionId);
      // Sent already and the flow did not move (refused, or not recognised): Proceed tries again, auto does not.
      if (auto && memory.lastSent.get(cache.txKey(tx, sub)) === next.actionId) return { success: true, message: "No actionable step for this subscriber" };
      memory.lastSent.set(cache.txKey(tx, sub), next.actionId);
      if (fresh) await this.startTransaction(sessionId, flow.id, tx, sub, s.npType, "manual");
      const jobId = randomUUID();
      await cache.setFlowStatus(tx, sub, "WORKING");
      void this.dispatch(sessionId, s, flow, tx, next.actionId).then(async (sent) => {
        // What was sent is in the transaction before the flow moves on (records are queued as they happen).
        await queue.run("record", async () => {});
        await cache.setFlowStatus(tx, sub, "AVAILABLE");
        // A step the workbench sent is done: carry on (the next step may be the workbench's again).
        // One it could not send stays next, for Proceed to try again.
        if (sent) await queue.run(`flow:${tx}`, () => this.act(sessionId, tx, sub)).catch(() => {});
      });
      return { success: true, message: "server is now responding with the mock data", jobIds: [jobId] };
    }
    if (next?.status === "LISTENING" && s.npType === "BAP") this.prepare(flow, tx, next.actionId);
    if (next?.status === "LISTENING" && next.expect && t.sessionId) {
      try {
        await cache.expect(sub, flow.id, sessionId, next.actionType);
      } catch (e) {
        throw new NackError((e as Error).message);
      }
      // Testing mode: an issuer session waiting for this one starts sending now.
      const w = this.waiting.get(`${flow.id}|${sub}`);
      if (w) {
        this.waiting.delete(`${flow.id}|${sub}`);
        void queue.run(`flow:${w.tx}`, () => this.act(w.sessionId, w.tx, w.sub)).catch(() => {});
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
    const prepared = this.o.memory.prepared;
    if (!what || prepared.has(`${tx}|${stepKey}`)) return;
    const issuer = this.o.parts().issuer;
    const applicationId = issuer?.applicationIn(tx);
    if (!issuer || !applicationId) return;
    prepared.add(`${tx}|${stepKey}`);
    if (what === "expireQuote") issuer.expireQuote(applicationId);
  }

  /** The participant's counterpart: the workbench's issuer, or the participant issuer as the workbench's investor app sees it. */
  private target(s: SessionCache): RunTarget {
    const parts = this.o.parts();
    // As investor app, the workbench sends to the participant issuer; in testing mode that is its own.
    if (s.npType === "BAP" || this.o.cache.ownParticipant(s.subscriberUrl)) return runTarget(parts);
    const p = parts.participants().find((x) => x.subscriber_url === s.subscriberUrl || (s.subscriberId && x.subscriber_id === s.subscriberId));
    if (!p) throw new Error(`${s.subscriberUrl} is not in the workbench's Registry`);
    return runTarget(parts, p.subscriber_id);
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
        await sendInvestorStep(this.target(s), this.o.memory.investorAppOf(tx), step, tx, flow);
      }
      return true;
    } catch (e) {
      console.error(`[workbench] ${flow.id} ${step.key}: ${(e as Error).message}`);
      return false;
    }
  }
}
