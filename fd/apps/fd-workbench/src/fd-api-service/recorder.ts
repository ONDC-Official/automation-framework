/**
 * The api-service's part of FD on the Beckn workbench: every message between a website session's
 * participant and the workbench is recorded, as a Beckn domain's api-service records it:
 *
 *   - an entry in the transaction's apiList (Redis `<txId>::<subscriberUrl>`), judged by the flow's
 *     own checks (L2, validations/l2/judge.ts);
 *   - the payload in automation-db (`POST /payload`);
 *   - the first message of a flow the participant starts binds to the waiting expectation
 *     (Redis `<subscriberUrl>`), and the session's flowMap and transactionIds are updated;
 *
 * then the flow moves on (fd-mock-service's FlowProcessor.act). Records are handled one at a time,
 * in order (the SerialQueue's "record" key), so a record always lands before its flow moves.
 */
import { randomUUID } from "node:crypto";
import type { Evidence, Exchange, JsonObject } from "@ondc-fd/fd-transport";
import type { SerialQueue } from "../utils/serial-queue.ts";
import { isObj, obj, parse } from "../utils/json.ts";
import type { WorkbenchCache } from "../fd-mock-service/index.ts";
import type { WorkbenchMemory } from "../fd-mock-service/index.ts";
import type { FlowLoader } from "../fd-mock-service/index.ts";
import type { FlowProcessor } from "../fd-mock-service/index.ts";
import type { ApiData, TransactionCache } from "../fd-mock-service/index.ts";
import { buildFlowMap } from "../fd-mock-service/index.ts";
import { nextStep } from "../fd-mock-service/index.ts";
import { learnFrom } from "../fd-mock-service/index.ts";
import { judge } from "../validations/index.ts";
import type { SessionSettings } from "./session-validations.ts";
import { settingsOf } from "./session-validations.ts";

export interface RecorderOptions {
  cache: WorkbenchCache;
  memory: WorkbenchMemory;
  flows: FlowLoader;
  /** Moves a flow on after a record. */
  processor: FlowProcessor;
  queue: SerialQueue;
  evidence: Evidence;
  /** automation-db, where payloads are kept (the website reads them by payloadId). */
  db?: { url: string; apiKey?: string };
}

export class Recorder {
  private readonly o: RecorderOptions;

  constructor(o: RecorderOptions) {
    this.o = o;
    o.evidence.onRecord((e) => void o.queue.run(`record`, () => this.onExchange(e)).catch(() => {}));
  }

  /** The participant's subscriberUrl on an exchange, if it is a session's participant. */
  private participantUrl(e: Exchange, ctx: JsonObject): string | undefined {
    const { cache, memory } = this.o;
    if (e.direction === "out") return cache.sessionAt(e.url);
    // The participant is the other end: the issuer (bpp_uri) when the workbench's investor app receives.
    const field = e.role === "INVESTOR_APP" || e.role === "investor-app" ? "bpp_uri" : "bap_uri";
    const claimed = typeof ctx[field] === "string" ? String(ctx[field]) : undefined;
    if (claimed) return cache.sessionAt(claimed);
    return e.counterparty ? memory.urlOfSigner.get(e.counterparty) : undefined;
  }

  private async onExchange(e: Exchange): Promise<void> {
    const { cache, memory } = this.o;
    if (!e.action || e.status === null && e.direction === "in") return;
    const req = parse(e.requestBody);
    const ctx = obj(req["context"]);
    const sub = this.participantUrl(e, ctx);
    if (!sub) return;
    const known = memory.sessions.get(sub)!;
    if (e.direction === "in" && e.counterparty && e.counterpartyVerified !== false) memory.urlOfSigner.set(e.counterparty, sub);

    const corr = obj(obj(req["fdEnvelope"])["correlation"]);
    const linked = [corr["applicationId"], corr["depositId"]].map((v) => (typeof v === "string" ? memory.txOfObject.get(`${v}::${sub}`) : undefined)).find((v) => v !== undefined);
    let tx = (typeof ctx["transaction_id"] === "string" ? (ctx["transaction_id"] as string) : undefined) ?? e.transactionId;
    let t = tx ? await cache.transaction(tx, sub) : null;
    if (!t && tx && e.direction === "in") {
      // The participant starts a flow: the request the waiting flow expects.
      const hit = await cache.takeExpectation(sub, e.action);
      if (hit) t = await this.o.processor.startTransaction(hit.sessionId, hit.flowId, tx, sub, known.npType, "default");
    }
    if (!t && linked) {
      // A webhook carries its own transaction_id: it belongs to the flow its application or deposit is in.
      tx = linked.tx;
      t = await cache.transaction(tx, sub);
    }
    if (!t && !isObj(req["context"])) {
      tx = memory.current.get(sub);
      t = tx ? await cache.transaction(tx, sub) : null;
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
    memory.touch(tx);
    t.latestAction = e.action;
    t.latestTimestamp = timestamp;
    if (!t.messageIds.includes(messageId)) t.messageIds.push(messageId);
    await cache.saveTransaction(tx, sub, t);
    memory.current.set(sub, tx);
    for (const id of [corr["applicationId"], corr["depositId"], obj(obj(answer["message"])["application"])["applicationId"], obj(obj(req["message"])["application"])["applicationId"]]) {
      if (typeof id === "string") memory.txOfObject.set(`${id}::${sub}`, { sub, tx });
    }
    if (known.npType === "BPP") learnFrom(memory.investorAppOf(tx), e, true);
    await this.store(t.sessionId ?? known.sessionId, t.flowId, tx, e, req, answer, payloadId, messageId);

    // A message moves the flow on (the mock's manual/:action → actUponFlow, and its own steps' completion).
    if (t.sessionId) void this.o.queue.run(`flow:${tx}`, () => this.o.processor.act(t!.sessionId!, tx!, sub)).catch(() => {});
  }

  /** Whether the flow's next step is the deliberate replay (`retry`) of `action`. */
  private async replayStep(t: TransactionCache, known: { sessionId: string }, tx: string, sub: string, action: string): Promise<boolean> {
    const { cache, flows } = this.o;
    const s = await cache.session(t.sessionId ?? known.sessionId);
    const flow = s ? await flows.flowOf(s, t.flowId).catch(() => undefined) : undefined;
    if (!flow) return false;
    const next = nextStep(buildFlowMap(t, flow, await cache.flowStatus(tx, sub)));
    return next?.actionType === action && flow.sequence.find((x) => x.key === next.actionId)?.scenario?.retry === true;
  }

  /** What the flow says about `e` (judge.ts), against the transaction before it. */
  private async judged(t: TransactionCache, known: { sessionId: string; npType: "BAP" | "BPP" }, e: Exchange) {
    try {
      const s = await this.o.cache.session(t.sessionId ?? known.sessionId);
      const flow = s ? await this.o.flows.flowOf(s, t.flowId) : undefined;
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

  // ── for the session settings (session-validations.ts) ───────────────────────────────────

  /**
   * The website session a message to the workbench belongs to, found by its participant: the
   * sender's URI in the context (bpp_uri when the workbench's investor app receives, bap_uri
   * otherwise), else the signer (a GET). With the session's settings and the message's transaction.
   */
  async messageSession(receiverRole: string, context: JsonObject | undefined, signer: string | undefined): Promise<{ sessionId: string; settings: SessionSettings; transaction: TransactionCache | null } | undefined> {
    const { cache, memory } = this.o;
    const field = receiverRole === "INVESTOR_APP" ? "bpp_uri" : "bap_uri";
    const claimed = context && typeof context[field] === "string" ? (context[field] as string) : undefined;
    const sub = (claimed ? cache.sessionAt(claimed) : undefined) ?? (signer ? memory.urlOfSigner.get(signer) : undefined);
    const known = sub ? memory.sessions.get(sub) : undefined;
    if (!sub || !known) return undefined;
    const s = await cache.session(known.sessionId);
    if (!s) return undefined;
    const tx = context && typeof context["transaction_id"] === "string" ? (context["transaction_id"] as string) : memory.current.get(sub);
    const transaction = tx ? await cache.transaction(tx, sub) : null;
    return { sessionId: known.sessionId, settings: settingsOf(s["sessionDifficulty"]), transaction };
  }
}
