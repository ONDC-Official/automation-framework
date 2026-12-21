/**
 * `createEngine(cfg)`: the stateful session API the mock playground drives and the report
 * service replays (M2-DESIGN §7). The engine itself holds no state: every call takes the
 * session state and returns the next one.
 */
import { checkEnvelope, isAcknowledgement } from "../envelope.js";
import { isRecord } from "../json.js";
import type { FdRoute } from "../routes.js";
import { lookupReplay, replayKey, type Finding, type ReplayEntry, type ReplayScope } from "../state.js";
import { indexDraft, indexObserveRequest } from "./discovery.js";
import { issuerDraft, issuerObserveReceipt, issuerObserveRequest, issuerSent } from "./issuer.js";
import { deducedExpectation, investorDraft, investorObserve, investorSent, retryOf } from "./investor.js";
import {
  ackBody,
  contextOf,
  correlationOf,
  EngineError,
  findMessage,
  makeFinding,
  makeKit,
  patchLedger,
  refusalExpectation,
  withFindings,
  withMessage,
  type Kit,
} from "./kit.js";
import { applyMutations } from "./scenario.js";
import { bodyHash, deserialiseFdState, emptyFdState, jsonCopy, serialiseFdState, withLedger, type FdState, type MessageRecord, type Verdict } from "./state.js";
import type { DraftResult, EngineConfig, FdEngine, Inbound, Json, ObserveResult, SentMessage, SessionState, StoredMessage } from "./types.js";

export function createEngine(cfg: EngineConfig): FdEngine {
  const kit = makeKit(cfg);

  /** The state with a ledger bound to this engine's role. */
  function bind(state: SessionState): FdState {
    const s = withLedger(state);
    if (s.engine.role === null) return patchLedger(s, { role: kit.role, self: kit.self });
    if (s.engine.role !== kit.role) throw new EngineError(`this state belongs to a session in which the workbench played ${s.engine.role}, not ${kit.role}`);
    return s;
  }

  function route(action: string): FdRoute {
    const found = kit.routes.find(action);
    if (!found) throw new EngineError(`action ${action} is not in the route table`);
    return found;
  }

  return {
    role: kit.role,
    routes: kit.routes,
    fixtures: kit.fixtures,
    initialState: (transactionId = null) => bind(emptyFdState(transactionId)),
    observe: async (state, inbound) => {
      const out = await observe(kit, bind(state), inbound);
      return { ...out, state: recordSnapshots(out.state) };
    },
    async draft(stateIn, request) {
      let state = bind(stateIn);
      const r = route(request.action);
      const scenario = request.scenario ?? {};
      if (scenario.retry !== undefined && scenario.retry !== false) {
        const m = retryOf(state, r.action, scenario.retry);
        const body = applyMutations(structuredClone(m.body), scenario.mutate);
        const out: DraftResult = { state, body, pathParams: { ...(m.pathParams ?? {}) }, messageId: contextOf(body).message_id ?? null };
        if (m.httpStatus !== undefined) out.httpStatus = m.httpStatus;
        return out;
      }
      let drafted: { state: FdState; body: Json; pathParams: Record<string, string>; httpStatus?: number };
      if (kit.role === "DEPOSIT_ISSUER") drafted = await issuerDraft(kit, state, r, request);
      else if (kit.role === "NETWORK_ADMIN") drafted = indexDraft(kit, state, r, request);
      else drafted = await investorDraft(kit, state, r, request);
      state = drafted.state;
      const draftedId = contextOf(drafted.body).message_id;
      const body = applyMutations(drafted.body, scenario.mutate);
      const messageId = contextOf(body).message_id ?? null;
      const expected = typeof draftedId === "string" ? state.engine.expectations[draftedId] : undefined;
      if (expected !== undefined && messageId !== draftedId && typeof messageId === "string") {
        const { [draftedId]: _moved, ...rest } = state.engine.expectations;
        state = patchLedger(state, { expectations: { ...rest, [messageId]: expected } });
      }
      // A message sent to be refused (scenario.expectRefusal): the participant must refuse it.
      // Without an explicit expectRefusal, a step that breaks something on purpose implies one: a bad
      // signature or lapsed TTL is a PROTOCOL refusal, a broken field limit FIELD_CONSTRAINT_VIOLATED,
      // an undeclared action group FD-PARTICIPANT-0003, matched by its code, reason or class.
      const expectRefusal =
        refusalExpectation(scenario.expectRefusal) ??
        (scenario.badSignature || scenario.expiredTtl
          ? "PROTOCOL"
          : scenario.fieldLimit
            ? "FIELD_CONSTRAINT_VIOLATED"
            : scenario.undeclaredGroup
              ? "FD-PARTICIPANT-0003|SERVICING_ACTION_NOT_DECLARED|PARTICIPANT"
              : undefined);
      if (expectRefusal !== undefined && typeof messageId === "string") {
        state = patchLedger(state, { expectations: { ...state.engine.expectations, [messageId]: expectRefusal } });
      }
      const out: DraftResult = { state, body, pathParams: drafted.pathParams, messageId };
      if (drafted.httpStatus !== undefined) out.httpStatus = drafted.httpStatus;
      return out;
    },
    sent: (state, message) => recordSnapshots(sent(kit, bind(state), message)),
    replayFor(state, requestMessageId) {
      const s = withLedger(state);
      const entry = Object.values(s.replay).find((e) => e.messageId === requestMessageId && e.callback !== undefined);
      if (entry?.callback) return structuredClone(entry.callback) as StoredMessage;
      const m = findMessage(s, (x) => x.direction === "out" && x.leg === "request" && x.inReplyTo === requestMessageId);
      return m ? { action: m.action, body: structuredClone(m.body), pathParams: { ...(m.pathParams ?? {}) } } : undefined;
    },
    serialise: (state) => serialiseFdState(withLedger(state)),
    deserialise: (text) => deserialiseFdState(text),
  };
}

/**
 * Issuer role: keeps every version of each application's snapshot (`engine.snapshots`), so a
 * scenario can later deliver an older one (`staleSnapshot`). The first snapshot seen at a
 * version is kept.
 */
function recordSnapshots(state: FdState): FdState {
  if (state.engine.role !== "DEPOSIT_ISSUER") return state;
  let snapshots = state.engine.snapshots;
  let changed = false;
  for (const app of Object.values(state.applications)) {
    if (!isRecord(app.snapshot) || !Number.isInteger(app.version) || app.version < 1) continue;
    const held = snapshots?.[app.applicationId];
    if (held?.[String(app.version)] !== undefined) continue;
    snapshots = { ...(snapshots ?? {}), [app.applicationId]: { ...(held ?? {}), [String(app.version)]: structuredClone(app.snapshot) } };
    changed = true;
  }
  return changed && snapshots ? patchLedger(state, { snapshots }) : state;
}

/** The replay scope of a POST request or callback the participant sent. */
function inboundScope(route: FdRoute, ctx: Json, messageId: string): ReplayScope {
  const fromApp = route.caller === "INVESTOR_APP";
  return {
    senderId: String(fromApp ? ctx.bap_id : ctx.bpp_id),
    recipientId: String(fromApp ? (ctx.bpp_id ?? "") : ctx.bap_id),
    action: route.action,
    messageId,
  };
}

async function observe(kit: Kit, stateIn: FdState, inbound: Inbound): Promise<ObserveResult> {
  let state = stateIn;
  const body = inbound.body;
  const ctx = contextOf(body);
  const messageId: string | null = typeof ctx.message_id === "string" ? ctx.message_id : null;
  const findings: Finding[] = [];
  const r = kit.routes.find(inbound.action);

  const record = (fields: Partial<MessageRecord>): void => {
    const rec: Omit<MessageRecord, "seq"> = {
      direction: "in",
      action: inbound.action,
      leg: fields.leg ?? "request",
      messageId,
      at: inbound.receivedAt ?? kit.timestamp(),
      bodyHash: bodyHash(body),
      body: jsonCopy(body),
      ...fields,
    };
    if (typeof ctx.transaction_id === "string") rec.transactionId = ctx.transaction_id;
    if (inbound.pathParams) rec.pathParams = { ...inbound.pathParams };
    if (inbound.httpStatus !== undefined) rec.httpStatus = inbound.httpStatus;
    [state] = withMessage(state, rec);
  };
  const finish = (extra: { replayOf?: string; verdict?: Verdict } = {}): ObserveResult => {
    state = withFindings(state, findings);
    const out: ObserveResult = { state, findings };
    if (extra.replayOf !== undefined) out.replayOf = extra.replayOf;
    if (extra.verdict !== undefined) out.verdict = extra.verdict;
    return out;
  };

  if (!r) {
    findings.push(makeFinding(kit, "route.unknown", undefined, `${inbound.action} is not an FD action`, { messageId }));
    record({});
    return finish();
  }
  const ack = isAcknowledgement(body);
  const leg: "request" | "response" = ack || (kit.role === "INVESTOR_APP" && r.kind === "request" && r.caller === "INVESTOR_APP") ? "response" : "request";
  const getRequest = leg === "request" && r.method === "GET";

  // 1. The envelope (v0). A GET carries no body: what arrives is fd-gate's frame, not the participant's.
  if (!getRequest) {
    const opts: Parameters<typeof checkEnvelope>[2] = { leg, expectedVersion: kit.version, catalogue: kit.catalogue };
    if (inbound.httpStatus !== undefined) opts.httpStatus = inbound.httpStatus;
    if (inbound.pathParams) opts.pathParams = inbound.pathParams;
    findings.push(...checkEnvelope(body, r, opts));
  }

  // 2. Direction: the participant sends only what its role sends.
  if (leg === "request") {
    const sender = kit.role === "INVESTOR_APP" ? "DEPOSIT_ISSUER" : "INVESTOR_APP";
    const callee = kit.role === "NETWORK_ADMIN" ? "INDEX" : kit.role === "DEPOSIT_ISSUER" ? "DEPOSIT_ISSUER" : "INVESTOR_APP";
    if (r.caller !== sender || r.callee !== callee) {
      findings.push(makeFinding(kit, "direction.sender", r, `${r.action} goes ${r.caller} → ${r.callee}; the workbench, as ${kit.role}, does not receive it from the participant under test`, { messageId }));
      record({ leg });
      return finish();
    }
  }

  // 3. The transaction and its endpoints.
  if (typeof ctx.transaction_id === "string") {
    if (state.transactionId === null) state = { ...state, transactionId: ctx.transaction_id };
    else if (state.transactionId !== ctx.transaction_id) {
      findings.push(makeFinding(kit, "context.transaction", r, `context.transaction_id ${ctx.transaction_id} is not this transaction's ${state.transactionId}`, { messageId, fieldPath: "/context/transaction_id" }));
    }
  }
  if (typeof ctx.bap_id === "string" && typeof ctx.bap_uri === "string" && state.engine.bap === null) {
    state = patchLedger(state, { bap: { subscriberId: ctx.bap_id, subscriberUri: ctx.bap_uri } });
  }
  if (typeof ctx.bpp_id === "string" && typeof ctx.bpp_uri === "string" && state.engine.bpp === null && kit.role !== "INVESTOR_APP") {
    state = patchLedger(state, { bpp: { subscriberId: ctx.bpp_id, subscriberUri: ctx.bpp_uri } });
  }
  if (state.engine.counterparty === null && kit.role !== "INVESTOR_APP" && state.engine.bap) state = patchLedger(state, { counterparty: state.engine.bap });

  // 4. Idempotency: a repeated message_id replays; the replay check runs before any rule.
  let scope: ReplayScope | undefined;
  if (leg === "request" && !getRequest && messageId) {
    scope = inboundScope(r, ctx, messageId);
    const held = lookupReplay(state, scope);
    if (held) {
      const original = findMessage(state, (m) => m.direction === "in" && m.action === r.action && m.messageId === messageId);
      if (held.requestBodyHash === bodyHash(body)) {
        // The same message again: judged once already, so no findings and no second effect.
        findings.length = 0;
        record({ leg, ...(original ? { replayOf: original.seq } : {}) });
        return finish({ replayOf: messageId });
      }
      findings.push(makeFinding(kit, "idempotency.message-id-reused", r, `message_id ${messageId} was already used for a different ${r.action} body; a repeat must be byte-identical (FD-PWB-0004)`, { messageId, fieldPath: "/context/message_id" }));
      record({ leg });
      return finish();
    }
  }

  // 5. The journey rules of the role the workbench plays.
  let verdict: Verdict | undefined;
  const extra: Partial<MessageRecord> = { leg };
  if (kit.role === "INVESTOR_APP") {
    const outcome = await investorObserve(kit, state, r, inbound, leg);
    state = outcome.state;
    findings.push(...outcome.findings);
    if (outcome.inReplyTo !== undefined) extra.inReplyTo = outcome.inReplyTo;
    if (outcome.applicationId !== undefined) extra.applicationId = outcome.applicationId;
  } else if (ack && kit.role === "DEPOSIT_ISSUER") {
    // The investor app's acknowledgement of a callback or webhook the workbench delivered.
    const outcome = issuerObserveReceipt(kit, state, r, inbound);
    findings.push(...outcome.findings);
    if (outcome.inReplyTo !== undefined) extra.inReplyTo = outcome.inReplyTo;
  } else if (!ack) {
    const outcome = kit.role === "DEPOSIT_ISSUER" ? issuerObserveRequest(kit, state, r, inbound) : { ...indexObserveRequest(kit, state, r, inbound), state, applicationId: undefined };
    state = outcome.state;
    findings.push(...outcome.findings);
    verdict = outcome.verdict;
    extra.verdict = outcome.verdict;
    if (outcome.applicationId !== undefined) extra.applicationId = outcome.applicationId;
  }
  const corr = correlationOf(body);
  if (extra.applicationId === undefined && typeof corr.applicationId === "string") extra.applicationId = corr.applicationId;
  if (Number.isInteger(corr.applicationVersion)) extra.applicationVersion = corr.applicationVersion;
  if (leg === "request" && r.kind === "callback" && typeof body?.fdEnvelope?.inReplyTo === "string") extra.inReplyTo = body.fdEnvelope.inReplyTo;
  record(extra);

  // 6. The replay store: the response a repeat of this message gets.
  if (scope) {
    const entry: ReplayEntry = {
      ...scope,
      response: r.kind === "request" && r.mode === "SYNC" ? null : ackBody(ctx),
      httpStatus: r.kind === "request" && r.mode === "ASYNC_ACK_CALLBACK" ? 202 : 200,
      receivedAt: inbound.receivedAt ?? kit.timestamp(),
      requestBodyHash: bodyHash(body),
    };
    state = { ...state, replay: { ...state.replay, [replayKey(scope)]: entry } };
  }
  return finish(verdict ? { verdict } : {});
}

function sent(kit: Kit, stateIn: FdState, message: SentMessage): FdState {
  let state = stateIn;
  const r = kit.routes.find(message.action);
  if (!r) throw new EngineError(`action ${message.action} is not in the route table`);
  const body = message.body;
  const ctx = contextOf(body);
  const messageId: string | null = typeof ctx.message_id === "string" ? ctx.message_id : null;
  const hash = bodyHash(body);
  const leg: "request" | "response" = kit.role !== "INVESTOR_APP" && r.kind === "request" ? "response" : "request";

  // A re-send of a message id already sent never has a second effect.
  const earlier = messageId ? findMessage(state, (m) => m.direction === "out" && m.action === r.action && m.messageId === messageId) : undefined;

  // The request this answers.
  let request: MessageRecord | undefined;
  const inbound = (m: MessageRecord) => m.direction === "in" && m.leg === "request" && m.replayOf === undefined;
  if (r.kind === "callback") {
    const id = isRecord(body?.fdEnvelope) ? body.fdEnvelope.inReplyTo : message.answering;
    request = findMessage(state, (m) => inbound(m) && m.action === r.inReplyTo && m.messageId === id);
  } else if (leg === "response") {
    const id = message.answering ?? (r.method === "GET" ? undefined : messageId);
    if (id !== undefined) request = findMessage(state, (m) => inbound(m) && m.action === r.action && m.messageId === id);
    else {
      const answered = new Set(state.engine.messages.filter((m) => m.direction === "out" && m.leg === "response" && m.action === r.action).map((m) => m.inReplyTo));
      request = [...state.engine.messages].reverse().find((m) => inbound(m) && m.action === r.action && !answered.has(m.messageId ?? undefined));
    }
  }

  // A re-send keeps the expectation of the message it repeats: the state has moved on since, so
  // deducing one afresh would read a correct retry as a stale request.
  const expectError =
    kit.role === "INVESTOR_APP" && leg === "request"
      ? (message.expectError ?? (messageId ? state.engine.expectations[messageId] : undefined) ?? (earlier ? earlier.expectError : deducedExpectation(kit, state, r, body)))
      // Any other role: a webhook or request drafted to be refused keeps the expectation set at draft,
      // so the receipt (issuerObserveReceipt) can judge the app's NACK against it.
      : messageId && r.kind !== "callback" && leg === "request"
        ? state.engine.expectations[messageId]
        : undefined;

  if (!earlier) {
    if (kit.role === "DEPOSIT_ISSUER") state = issuerSent(kit, state, r, body, request);
    else if (kit.role === "INVESTOR_APP") state = investorSent(kit, state, r, body);
  }

  const corr = correlationOf(body);
  const rec: Omit<MessageRecord, "seq"> = {
    direction: "out",
    action: r.action,
    leg,
    messageId,
    at: kit.timestamp(),
    senderId: kit.self.subscriberId,
    bodyHash: hash,
    body: jsonCopy(body),
    pathParams: { ...(message.pathParams ?? {}) },
  };
  if (typeof ctx.transaction_id === "string") rec.transactionId = ctx.transaction_id;
  if (request?.messageId) rec.inReplyTo = request.messageId;
  else if (r.kind === "callback" && typeof body?.fdEnvelope?.inReplyTo === "string") rec.inReplyTo = body.fdEnvelope.inReplyTo;
  if (message.httpStatus !== undefined) rec.httpStatus = message.httpStatus;
  if (earlier && (earlier.bodyHash === hash || message.replay)) rec.replayOf = earlier.seq;
  if (typeof corr.applicationId === "string") rec.applicationId = corr.applicationId;
  if (Number.isInteger(corr.applicationVersion)) rec.applicationVersion = corr.applicationVersion;
  if (expectError !== undefined) rec.expectError = expectError;
  if (state.transactionId === null && typeof ctx.transaction_id === "string") state = { ...state, transactionId: ctx.transaction_id };
  [state] = withMessage(state, rec);

  // The replay store: what a repeat of the request gets — its SYNC answer, or the callback to re-send.
  if (request && !earlier && request.messageId && kit.role !== "INVESTOR_APP") {
    const scope = inboundScope(kit.routes.get(request.action), contextOf(request.body), request.messageId);
    const key = replayKey(scope);
    const held = state.replay[key];
    if (held) {
      const next: ReplayEntry = { ...held };
      if (leg === "response") {
        if (held.response === null) {
          next.response = jsonCopy(body);
          next.httpStatus = message.httpStatus ?? 200;
        }
      } else if (held.callback === undefined) {
        next.callback = { action: r.action, body: jsonCopy(body), pathParams: { ...(message.pathParams ?? {}) } };
      }
      state = { ...state, replay: { ...state.replay, [key]: next } };
    }
  }
  return state;
}
