/**
 * The workbench as **investor app** (the issuer is under test): it drafts every request of the
 * booking journey from what it holds — the quote as received, the highest application version
 * seen, the digest echoed unchanged — and judges what the issuer sends back: callbacks pair with
 * requests, the version moves by exactly one per change, the quote's digest recomputes and its
 * signature verifies, and the deposit is booked on the quoted terms.
 */
import { computeTermsDigest, parseSignatureKeyId, verifyQuoteSignature, verifyTermsDigest } from "../digest.js";
import { isAcknowledgement } from "../envelope.js";
import { isRecord, jsonEqual, type JsonObject } from "../json.js";
import type { FdRoute } from "../routes.js";
import { putApplication, putDeposit, putQuote, type ApplicationRecord, type Finding, type QuoteRecord } from "../state.js";
import { businessDayDeadline } from "../sla.js";
import {
  FUNDED_STATES,
  identifierValues,
  OUTCOMES_NEEDING_BASIS,
  REFUND_STATE_RANK,
  refundSlaDays,
  sameAccount,
  TERMINAL_STATES,
  WITHDRAWAL_OUTCOME,
} from "./application.js";
import { refusalMatches,
  contextOf,
  correlationOf,
  EngineError,
  findMessage,
  lastSent,
  makeFinding,
  messageOf,
  newContext,
  newEnvelope,
  patchLedger,
  transactionIdFor,
  type Kit,
  refusalExpectation,
} from "./kit.js";
import { fromPaise, moneyEqual, toPaise } from "./money.js";
import type { JourneyRule } from "./rules.js";
import { bodyHash, type Endpoint, type FdState, type MessageRecord } from "./state.js";
import { addDays, addDuration, addTenure, durationMs, istDate, istTimestamp } from "./time.js";
import type { DraftRequest, Inbound, Json } from "./types.js";
import { effectiveYield, runInterest, type CompoundingBasis } from "./interest.js";
import { breakFieldLimit, type FieldConstraint } from "./field-limits.js";
import { investorServicingDraft } from "./servicing.js";

const MIN_QUOTE_VALIDITY_MS = 30 * 60 * 1000;

/** Slack on business-day bounds for the two parties' clocks and the message in transit. */
const CLOCK_ALLOWANCE_MS = 5 * 60 * 1000;

/** `ActionRequired.actionType`'s reserved values, from the spec (`x-fd-reserved-values`). */
function reservedActionTypes(kit: Kit): string[] {
  const schemas = isRecord(kit.spec.components) && isRecord(kit.spec.components.schemas) ? kit.spec.components.schemas : {};
  const actionType = (schemas as Json).ActionRequired?.properties?.actionType;
  const reserved = isRecord(actionType) ? actionType["x-fd-reserved-values"] : undefined;
  return Array.isArray(reserved) ? reserved.map(String) : [];
}

export interface JudgeOutcome {
  state: FdState;
  findings: Finding[];
  applicationId?: string;
  inReplyTo?: string;
}

// ── observe: the issuer's callbacks, webhooks and SYNC answers ────────────────

/** The workbench request a SYNC answer (or acknowledgement) answers. */
export function pairResponse(state: FdState, route: FdRoute, inbound: Inbound): MessageRecord | undefined {
  const sentRequests = (m: MessageRecord) => m.direction === "out" && m.leg === "request" && m.action === route.action;
  if (inbound.requestMessageId) return findMessage(state, (m) => sentRequests(m) && m.messageId === inbound.requestMessageId);
  const echoed = contextOf(inbound.body).message_id;
  const byId = typeof echoed === "string" ? findMessage(state, (m) => sentRequests(m) && m.messageId === echoed) : undefined;
  if (byId) return byId;
  if (route.method !== "GET") return undefined;
  // A GET's answer has a fresh message_id: the latest request of the action not yet answered.
  const answered = new Set(state.engine.messages.filter((m) => m.direction === "in" && m.leg === "response" && m.action === route.action).map((m) => m.inReplyTo));
  for (let i = state.engine.messages.length - 1; i >= 0; i--) {
    const m = state.engine.messages[i] as MessageRecord;
    if (sentRequests(m) && m.replayOf === undefined && !answered.has(m.messageId ?? undefined)) return m;
  }
  return undefined;
}

export async function investorObserve(kit: Kit, stateIn: FdState, route: FdRoute, inbound: Inbound, leg: "request" | "response"): Promise<JudgeOutcome> {
  let state = stateIn;
  const body = inbound.body;
  const ctx = contextOf(body);
  const messageId: string | null = typeof ctx.message_id === "string" ? ctx.message_id : null;
  const findings: Finding[] = [];
  const find = (rule: JourneyRule, detail: string, extra: { fieldPath?: string; errorCode?: string; reference?: string } = {}) =>
    findings.push(makeFinding(kit, rule, route, detail, { messageId, ...extra }));
  const out: JudgeOutcome = { state, findings };

  // The context names the workbench as bap and the issuer under test as bpp.
  if (isRecord(body) && isRecord(body.context)) {
    if (ctx.bap_id !== kit.self.subscriberId) find("context.addressing", `context.bap_id ${String(ctx.bap_id)} is not the workbench's ${kit.self.subscriberId}`, { fieldPath: "/context/bap_id" });
    const issuer = state.engine.counterparty;
    if (issuer && route.callee !== "INDEX" && ctx.bpp_id !== undefined && ctx.bpp_id !== issuer.subscriberId) {
      find("context.addressing", `context.bpp_id ${String(ctx.bpp_id)} is not the issuer under test ${issuer.subscriberId}`, { fieldPath: "/context/bpp_id" });
    }
  }

  let request: MessageRecord | undefined;
  if (leg === "response") {
    request = pairResponse(state, route, inbound);
    if (!request) {
      find("sync.paired", `this ${route.action} answer pairs with no request the workbench sent`);
      return finish();
    }
    if (request.messageId) out.inReplyTo = request.messageId;
    // The answer to a POST echoes the request's message_id; a GET's answer has a fresh one.
    if (route.method !== "GET" && request.messageId && messageId !== request.messageId) {
      find("sync.paired", `the answer's context.message_id ${String(messageId)} does not echo the request's ${request.messageId}`, { fieldPath: "/context/message_id" });
    }
    if (isAcknowledgement(body)) {
      const status = body.message.ack.status;
      if (status === "NACK") judgeRefusal(body.error, undefined);
      else if (route.mode === "SYNC" && route.action !== "discovery_schemes_query") {
        // the envelope check reports a bare ACK to a SYNC request
      } else if (request.expectError) {
        // An async ACK only says the request was accepted for processing; the refusal is due on the callback.
      }
      // A repeated request is acknowledged as the original was (scenario 35).
      compareReplayedAnswer(request);
      return finish();
    }
    if (request.expectError) find("issuer.expected-refusal", `${route.action} was sent to be refused with ${request.expectError}, but the issuer answered it`, { errorCode: request.expectError });
    compareReplayedAnswer(request);
    await judgeSyncAnswer(request);
    return finish();
  }

  // A callback or webhook.
  if (route.kind === "callback") {
    const inReplyTo = body?.fdEnvelope?.inReplyTo;
    request = typeof inReplyTo === "string" ? findMessage(state, (m) => m.direction === "out" && m.leg === "request" && m.messageId === inReplyTo) : undefined;
    if (!request) find("callback.in-reply-to", `inReplyTo ${String(inReplyTo)} names no request the workbench sent in this transaction`, { fieldPath: "/fdEnvelope/inReplyTo" });
    else if (request.action !== route.inReplyTo) {
      find("callback.in-reply-to", `inReplyTo names a ${request.action} request, but ${route.action} answers ${String(route.inReplyTo)}`, { fieldPath: "/fdEnvelope/inReplyTo" });
      request = undefined;
    }
    if (request?.messageId) out.inReplyTo = request.messageId;
  }
  const msg = messageOf(body);
  const error = isRecord(msg.error) ? msg.error : undefined;
  // The correlation chain: a callback names its request's application, and the quote and deposit held.
  const corr = correlationOf(body);
  if (request?.applicationId && corr.applicationId !== undefined && corr.applicationId !== request.applicationId) {
    find("journey.correlation", `correlation.applicationId ${String(corr.applicationId)} is not ${request.applicationId}, the application of the request answered`, { fieldPath: "/fdEnvelope/correlation/applicationId" });
  }
  const heldApp = typeof corr.applicationId === "string" ? state.applications[corr.applicationId] : undefined;
  const nowOn = isRecord(msg.application) && typeof msg.application.quoteId === "string" ? msg.application.quoteId : heldApp?.quoteId;
  if (typeof corr.quoteId === "string" && nowOn && corr.quoteId !== nowOn) {
    find("journey.correlation", `correlation.quoteId ${corr.quoteId} is not the application's quote ${nowOn}`, { fieldPath: "/fdEnvelope/correlation/quoteId" });
  }
  if (isRecord(msg.deposit) && corr.depositId !== undefined && corr.depositId !== msg.deposit.depositId) {
    find("journey.correlation", `correlation.depositId ${String(corr.depositId)} is not the deposit's ${String(msg.deposit.depositId)}`, { fieldPath: "/fdEnvelope/correlation/depositId" });
  }
  if (request) {
    if (error) judgeRefusal(error, msg.application);
    else if (request.expectError) find("issuer.expected-refusal", `${request.action} was sent to be refused with ${request.expectError}, but the issuer accepted it`, { errorCode: request.expectError });
    compareReplayedCallback(request);
  } else if (error) {
    for (const problem of kit.catalogue.errorProblems(error)) find("issuer.error-catalogue", problem, { fieldPath: "/message/error" });
  }
  if (isRecord(msg.application)) judgeApplication(msg.application, error !== undefined, request, "/message/application");
  judgeActionContent(msg);
  switch (route.action) {
    case "on_consent_withdraw":
      if (request && !error) judgeWithdrawal(request, msg);
      break;
    case "on_application_cancel":
      if (request && !error && isRecord(msg.application)) judgeCancellation(request, msg.application, heldApp);
      break;
    case "on_refund_status":
      if (isRecord(msg.refund)) judgeRefund(msg.refund, msg.application);
      break;
    case "on_application_state_change":
      if (isRecord(msg.application)) judgeStateChange(msg.application, heldApp);
      break;
    case "on_action_required":
      judgeActionRequired(msg);
      break;
    default:
      break;
  }
  return finish();

  function finish(): JudgeOutcome {
    out.state = state;
    return out;
  }

  /** A refusal: registered and catalogue-valid, the expected one, and FD-PROTOCOL-0011 naming the current version. */
  function judgeRefusal(errorObject: Json, application: Json | undefined): void {
    const where = leg === "response" ? "/error" : "/message/error";
    // A NACK's error is already checked against the catalogue by the envelope check (ack.error-catalogue).
    if (leg !== "response") for (const problem of kit.catalogue.errorProblems(errorObject)) find("issuer.error-catalogue", problem, { fieldPath: where });
    const code = isRecord(errorObject) ? errorObject.code : undefined;
    if (!request) return;
    if (request.expectError) {
      // The expectation may name a code, a reason, a class or ANY: any listed alternative satisfies it.
      if (!refusalMatches(request.expectError, errorObject)) find("issuer.expected-refusal", `${request.action} was sent to be refused with ${request.expectError}; the issuer refused it with ${String(code)}`, { errorCode: request.expectError, fieldPath: `${where}/code` });
    } else if (!explainedRefusal(code, errorObject, request)) {
      find("issuer.unexpected-refusal", `the issuer refused a correct ${request.action} with ${String(code)}: ${String(errorObject?.message ?? "")}`, { fieldPath: `${where}/code` });
    }
    if (code === "FD-PROTOCOL-0011" && isRecord(application) && Number.isInteger(application.version) && errorObject.reference !== String(application.version)) {
      find("issuer.refusal-reference", `FD-PROTOCOL-0011 must carry the current version ${application.version} in reference, not ${JSON.stringify(errorObject.reference)}`, { fieldPath: `${where}/reference`, reference: String(application.version) });
    }
    if (code === "FD-PROTOCOL-0012" && !(typeof errorObject.fieldPath === "string" && errorObject.fieldPath.startsWith("/"))) {
      find("issuer.refusal-field-path", `FD-PROTOCOL-0012 must name the contradicted field in fieldPath, not ${JSON.stringify(errorObject.fieldPath)}`, { fieldPath: `${where}/fieldPath` });
    }
  }

  /** A refusal the workbench did not ask for is still right when the state explains it. */
  function explainedRefusal(code: unknown, errorObject: Json, req: MessageRecord): boolean {
    if (code === "FD-PROTOCOL-0011") return errorObject.reference !== undefined && errorObject.reference !== String(req.applicationVersion);
    if (code === "FD-PRODUCT-0007") {
      const app = req.applicationId ? state.applications[req.applicationId] : undefined;
      const quote = app?.quoteId ? state.quotes[app.quoteId] : undefined;
      return quote !== undefined && Date.parse(quote.validTill) < kit.now().getTime();
    }
    return false;
  }

  /** A repeated request gets its original answer (scenario 35), compared without the timestamp. */
  function compareReplayedAnswer(req: MessageRecord): void {
    if (!wasRetried(req)) return;
    const earlier = findMessage(state, (m) => m.direction === "in" && m.leg === "response" && m.inReplyTo === req.messageId);
    if (earlier && !sameAnswer(earlier.body, body)) find("issuer.replay-response", `a repeat of ${req.action} ${String(req.messageId)} got a different answer from the original`);
  }

  function compareReplayedCallback(req: MessageRecord): void {
    if (!wasRetried(req)) return;
    const earlier = findMessage(state, (m) => m.direction === "in" && m.leg === "request" && m.action === route.action && m.inReplyTo === req.messageId);
    if (!earlier || earlier.messageId === messageId) return;
    const before = messageOf(earlier.body);
    const now = messageOf(body);
    const outcome = (m: Json) => [m?.error?.code ?? null, m?.application?.version ?? null];
    if (!jsonEqual(outcome(before), outcome(now))) {
      find("issuer.replay-response", `a repeat of ${req.action} ${String(req.messageId)} got a second, different outcome (${JSON.stringify(outcome(now))} after ${JSON.stringify(outcome(before))}): a replay must not produce a second effect`);
    }
  }

  function wasRetried(req: MessageRecord): boolean {
    return state.engine.messages.some((m) => m.direction === "out" && m.leg === "request" && m.messageId === req.messageId && m.seq !== req.seq);
  }

  /** The application an issuer message carries: versions, masking, the quote it is on. */
  function judgeApplication(application: Json, refused: boolean, req: MessageRecord | undefined, ptr: string): void {
    const id = application.applicationId;
    const held = typeof id === "string" ? state.applications[id] : undefined;
    if (!held) {
      find("issuer.application-consistent", `application ${String(id)} is not one the workbench created in this transaction`, { fieldPath: `${ptr}/applicationId` });
      return;
    }
    out.applicationId = id;
    for (const valuePtr of identifierValues(application)) find("issuer.identifier-masked", "a response carries an identifier's value; only maskedValue may be returned", { fieldPath: `${ptr}${valuePtr}` });
    const version = application.version;
    if (!Number.isInteger(version)) return; // the envelope check reports it
    const hash = bodyHash(application);
    const seen = state.engine.versionsSeen[id] ?? {};
    if (seen[String(version)] !== undefined && seen[String(version)] !== hash) {
      find("issuer.version-not-incremented", `application ${id} version ${version} was seen before with different content: every change increments the version`, { fieldPath: `${ptr}/version` });
    }
    if (req && req.applicationId === id && req.replayOf === undefined) {
      if (refused) {
        if (req.applicationVersion !== undefined && version < req.applicationVersion) {
          find("issuer.version-decreased", `the refusal states version ${version}, older than the ${req.applicationVersion} the request was decided against`, { fieldPath: `${ptr}/version` });
        }
      } else {
        const expected = req.action === "application_create" ? 1 : req.applicationVersion !== undefined ? req.applicationVersion + 1 : undefined;
        if (expected !== undefined && version !== expected) {
          find("issuer.version-increment", `accepting ${req.action} decided against version ${String(req.applicationVersion ?? "none")} must give version ${expected}, not ${version}`, { fieldPath: `${ptr}/version` });
        }
      }
    }
    if (typeof application.quoteId === "string" && held.quoteId && application.quoteId !== held.quoteId) {
      find("issuer.application-consistent", `the application is on quote ${application.quoteId}, but the workbench holds ${held.quoteId}`, { fieldPath: `${ptr}/quoteId` });
    }
    if (isRecord(application.quoteDigest) && held.quoteDigest && application.quoteDigest.value !== held.quoteDigest) {
      find("issuer.application-consistent", "application.quoteDigest is not the termsDigest of the quote as received", { fieldPath: `${ptr}/quoteDigest` });
    }
    const versionsSeen = { ...state.engine.versionsSeen, [id]: { ...seen, [String(version)]: seen[String(version)] ?? hash } };
    state = patchLedger(state, { versionsSeen });
    // The highest version wins; an older snapshot arriving late is discarded (scenario 38).
    if (version > held.version) {
      const next: ApplicationRecord = { ...held, version, state: application.state, snapshot: structuredClone(application), updatedAt: kit.timestamp() };
      if (typeof application.depositId === "string") next.depositId = application.depositId;
      state = putApplication(state, next);
    }
  }

  async function judgeSyncAnswer(req: MessageRecord): Promise<void> {
    const msg = messageOf(body);
    switch (route.action) {
      case "quote_request":
        await judgeQuote(req, msg.quote);
        break;
      case "consent_grant": {
        const consents = { ...state.engine.consents };
        for (const c of Array.isArray(msg.consents) ? msg.consents : []) if (isRecord(c) && typeof c.consentId === "string") consents[c.consentId] = structuredClone(c) as JsonObject;
        state = patchLedger(state, { consents });
        break;
      }
      case "application_read":
      case "application_resume":
        if (isRecord(msg.application)) judgeApplication(msg.application, false, undefined, "/message/application");
        break;
      case "deposit_read":
        if (isRecord(msg.deposit)) judgeDeposit(msg.deposit, "/message/deposit");
        break;
      case "payment_read":
        if (isRecord(msg.paymentInstruction)) judgePayment(msg.paymentInstruction, "/message/paymentInstruction");
        judgeRefundsVisible(msg.refunds, req);
        break;
      case "kyc_status_read":
        if (isRecord(msg.kycStanding)) judgeKycStanding(req, msg.kycStanding);
        break;
      default:
        break;
    }
  }

  /** The investor's KYC standing with the issuer that answered (KycStanding): indicative, but consistent. */
  function judgeKycStanding(req: MessageRecord, standing: Json): void {
    const ptr = "/message/kycStanding";
    if (standing.issuerSubscriberId !== ctx.bpp_id) {
      find("issuer.kyc-standing", `kycStanding names issuer ${String(standing.issuerSubscriberId)}, not the issuer that answered (${String(ctx.bpp_id)})`, { fieldPath: `${ptr}/issuerSubscriberId` });
    }
    if (standing.retryAfter !== undefined && standing.kycRecord !== "UNDETERMINED") {
      find("issuer.kyc-standing", `retryAfter is given with kycRecord ${String(standing.kycRecord)}; it belongs only to an UNDETERMINED answer`, { fieldPath: `${ptr}/retryAfter` });
    }
    const scheme = messageOf(req.body).schemeId;
    if (scheme === undefined && standing.vkycRequired !== undefined) {
      find("issuer.kyc-standing", "vkycRequired is given although the request named no scheme to evaluate it against", { fieldPath: `${ptr}/vkycRequired` });
    } else if (scheme !== undefined && typeof standing.vkycRequired !== "boolean") {
      find("issuer.kyc-standing", `the request named scheme ${String(scheme)}, so vkycRequired is evaluated against its kycWaiverRule and stated`, { fieldPath: `${ptr}/vkycRequired` });
    }
  }

  // ── cancellation, refunds, state changes, action required, consent withdrawal ──

  /** The payment instruction of an application, as the app last heard of it. */
  function paymentOf(applicationId: unknown): Json | undefined {
    if (typeof applicationId !== "string") return undefined;
    const id = (state.applications[applicationId]?.snapshot as Json | undefined)?.paymentInstructionId;
    if (typeof id === "string" && state.engine.payments[id]) return state.engine.payments[id];
    return Object.values(state.engine.payments).find((p) => p.applicationId === applicationId);
  }

  /** Whether the investor's money reached the issuer for this application, as the app knows it. */
  function fundsRealised(applicationId: unknown, before: ApplicationRecord | undefined): boolean {
    return paymentOf(applicationId)?.state === "REALISED" || (before !== undefined && FUNDED_STATES.includes(before.state));
  }

  /** The application_cancel the workbench sent for an application and the issuer accepted. */
  function acceptedCancellation(applicationId: unknown): MessageRecord | undefined {
    const sentCancels = state.engine.messages.filter((m) => m.direction === "out" && m.action === "application_cancel" && m.applicationId === applicationId && m.replayOf === undefined);
    return sentCancels.find((s) => {
      const cb = state.engine.messages.find((m) => m.direction === "in" && m.action === "on_application_cancel" && m.inReplyTo === s.messageId);
      return cb !== undefined && !isRecord(messageOf(cb.body).error);
    });
  }

  /** When the app first saw the application REFUND_PENDING (the refund trigger's moment), or undefined. */
  function refundPendingSince(applicationId: unknown): number | undefined {
    const m = state.engine.messages.find((x) => x.direction === "in" && messageOf(x.body).application?.applicationId === applicationId && messageOf(x.body).application?.state === "REFUND_PENDING");
    return m ? Date.parse(m.at) : undefined;
  }

  /** The end of "T+N business days" from `from`, with an allowance for the two clocks' skew. */
  function businessBound(from: number, days: number): number {
    return businessDayDeadline(from, days, kit.calendar) + CLOCK_ALLOWANCE_MS;
  }

  function judgeCancellation(req: MessageRecord, application: Json, before: ApplicationRecord | undefined): void {
    const ptr = "/message/application";
    if (fundsRealised(application.applicationId, before)) {
      if (application.state !== "REFUND_PENDING") {
        find("issuer.cancellation", `funds were realised on ${String(paymentOf(application.applicationId)?.paymentInstructionId ?? "the payment")}, so the cancellation must leave the application REFUND_PENDING with the refund obliged on the issuer, not ${String(application.state)}: cancelling is never a way for money to go missing`, { fieldPath: `${ptr}/state` });
        return;
      }
      if (typeof application.obligedParty !== "string" || !application.obligedParty.startsWith("N-02")) {
        find("issuer.cancellation", `REFUND_PENDING names ${JSON.stringify(application.obligedParty)} as the obliged party; the refund obligation is the issuer's (N-02)`, { fieldPath: `${ptr}/obligedParty` });
      }
      const bound = businessBound(Date.parse(req.at), 2);
      if (typeof application.slaDeadline !== "string" || !(Date.parse(application.slaDeadline) <= bound)) {
        find("issuer.cancellation", `a refund after a cancellation is initiated within T+2 business days (by ${istTimestamp(new Date(bound - CLOCK_ALLOWANCE_MS))}); slaDeadline is ${JSON.stringify(application.slaDeadline)}`, { fieldPath: `${ptr}/slaDeadline` });
      }
    } else if (application.state !== "CANCELLED") {
      find("issuer.cancellation", `no funds were realised, so the cancellation leaves the application CANCELLED, not ${String(application.state)}`, { fieldPath: `${ptr}/state` });
    }
  }

  function judgeRefund(refund: Json, application: Json): void {
    const ptr = "/message/refund";
    const corr = correlationOf(body);
    if (corr.refundId !== undefined && corr.refundId !== refund.refundId) {
      find("journey.correlation", `correlation.refundId ${String(corr.refundId)} is not the refund's ${String(refund.refundId)}`, { fieldPath: "/fdEnvelope/correlation/refundId" });
    }
    const app = typeof refund.applicationId === "string" ? state.applications[refund.applicationId] : undefined;
    if (!app) {
      find("issuer.application-consistent", `the refund is for application ${String(refund.applicationId)}, which the workbench did not create in this transaction`, { fieldPath: `${ptr}/applicationId` });
      return;
    }
    const payment = paymentOf(refund.applicationId);
    if (!payment || payment.paymentInstructionId !== refund.paymentInstructionId) {
      find("issuer.refund", `the refund names payment instruction ${String(refund.paymentInstructionId)}, not the application's ${String(payment?.paymentInstructionId ?? "(none)")}`, { fieldPath: `${ptr}/paymentInstructionId` });
    } else {
      if (!moneyEqual(refund.amount, payment.amount)) find("issuer.refund", `the refund is for ${String(refund.amount?.amount)}, not the ${String(payment.amount?.amount)} realised`, { fieldPath: `${ptr}/amount` });
      const destination = refund.destinationAccount;
      if (!isRecord(destination)) {
        find("issuer.refund", "the refund names no destinationAccount: a refund returns to the source account, and says which (FD-REF-03)", { fieldPath: `${ptr}/destinationAccount` });
      } else {
        if (!sameAccount(destination, payment.sourceAccount)) find("issuer.refund", "the refund goes to an account other than the source of the payment: a refund returns to the source account (FD-REF-03)", { fieldPath: `${ptr}/destinationAccount` });
        if (typeof destination.accountNumber === "string") find("issuer.refund", "destinationAccount carries a full account number; a response carries it masked", { fieldPath: `${ptr}/destinationAccount/accountNumber` });
      }
    }
    const cancel = acceptedCancellation(refund.applicationId);
    if (cancel && refund.trigger !== "INVESTOR_CANCELLATION") {
      find("issuer.refund", `the investor cancelled after funding, so the trigger is INVESTOR_CANCELLATION, not ${String(refund.trigger)}`, { fieldPath: `${ptr}/trigger` });
    } else if (!cancel && refund.trigger === "INVESTOR_CANCELLATION") {
      find("issuer.refund", "the trigger is INVESTOR_CANCELLATION, but the investor cancelled nothing", { fieldPath: `${ptr}/trigger` });
    }
    // The SLA of the trigger the facts imply: an investor's cancellation, or the one stated.
    const trigger = cancel ? "INVESTOR_CANCELLATION" : refund.trigger;
    const days = refundSlaDays(trigger);
    const from = cancel ? Date.parse(cancel.at) : (refundPendingSince(refund.applicationId) ?? Date.parse(String(ctx.timestamp)));
    const bound = businessBound(from, days);
    if (!(Date.parse(String(refund.slaDeadline)) <= bound)) {
      find("issuer.refund", `a ${String(trigger)} refund is due within T+${days} business day${days > 1 ? "s" : ""} (by ${istTimestamp(new Date(bound - CLOCK_ALLOWANCE_MS))}); slaDeadline is ${JSON.stringify(refund.slaDeadline)}`, { fieldPath: `${ptr}/slaDeadline` });
    }
    const prior = typeof refund.refundId === "string" ? (state.engine.refunds ?? {})[refund.refundId] : undefined;
    const rank = REFUND_STATE_RANK[String(refund.state)] ?? -1;
    if (prior) {
      const was = REFUND_STATE_RANK[String(prior.state)] ?? -1;
      if (rank < was || (was === 3 && refund.state !== prior.state)) {
        find("issuer.refund", `refund ${String(refund.refundId)} was ${String(prior.state)}; it cannot move to ${String(refund.state)}`, { fieldPath: `${ptr}/state` });
      }
    }
    if (refund.state === "COMPLETED" && typeof refund.completedAt !== "string") find("issuer.refund", "a COMPLETED refund states completedAt", { fieldPath: `${ptr}/completedAt` });
    if (isRecord(application) && refund.state !== "FAILED") {
      const want = refund.state === "COMPLETED" ? "REFUNDED" : "REFUND_PENDING";
      if (application.state !== want) find("issuer.refund", `a ${String(refund.state)} refund leaves the application ${want}; it is ${String(application.state)}`, { fieldPath: "/message/application/state" });
    }
    if (typeof refund.refundId === "string" && (!prior || rank >= (REFUND_STATE_RANK[String(prior.state)] ?? -1))) {
      state = patchLedger(state, { refunds: { ...(state.engine.refunds ?? {}), [refund.refundId]: structuredClone(refund) as JsonObject } });
    }
  }

  /** payment_read's `refunds`: every refund pushed so far, no older than pushed (FD-REF-03). */
  function judgeRefundsVisible(listed: Json, req: MessageRecord): void {
    const applicationId = req.pathParams?.applicationId ?? req.applicationId;
    const refunds: Json[] = Array.isArray(listed) ? listed : [];
    for (const seen of Object.values(state.engine.refunds ?? {}).filter((r) => r.applicationId === applicationId)) {
      const at = refunds.findIndex((r) => isRecord(r) && r.refundId === seen.refundId);
      if (at < 0) {
        find("issuer.refund-visible", `refund ${String(seen.refundId)}, pushed on on_refund_status, is not in payment_read's refunds: a missed push must be recoverable here`, { fieldPath: "/message/refunds" });
      } else if ((REFUND_STATE_RANK[String(refunds[at].state)] ?? -1) < (REFUND_STATE_RANK[String(seen.state)] ?? -1)) {
        find("issuer.refund-visible", `payment_read states refund ${String(seen.refundId)} ${String(refunds[at].state)}, older than the ${String(seen.state)} already pushed`, { fieldPath: `/message/refunds/${at}/state` });
      }
    }
    for (const r of refunds) {
      if (!isRecord(r) || typeof r.refundId !== "string") continue;
      const held = (state.engine.refunds ?? {})[r.refundId];
      if (!held || (REFUND_STATE_RANK[String(r.state)] ?? -1) >= (REFUND_STATE_RANK[String(held.state)] ?? -1)) {
        state = patchLedger(state, { refunds: { ...(state.engine.refunds ?? {}), [r.refundId]: structuredClone(r) as JsonObject } });
      }
    }
  }

  function judgeStateChange(application: Json, before: ApplicationRecord | undefined): void {
    const ptr = "/message/application";
    // BOOKED → REFUND_PENDING is a cancellation after booking (sameDayCancellationAfterBooking).
    const lateCancel = before?.state === "BOOKED" && application.state === "REFUND_PENDING";
    if (before && TERMINAL_STATES.includes(before.state) && !lateCancel && application.state !== before.state && Number(application.version) > before.version) {
      find("issuer.state-change", `application ${String(application.applicationId)} was ${before.state}, a terminal state; it cannot move to ${String(application.state)}`, { fieldPath: `${ptr}/state` });
    }
    if (application.state === "REJECTED") {
      if (!isRecord(application.rejection)) {
        find("issuer.state-change", "a REJECTED application carries no rejection: it must carry a coded reason (FD-ERR-04)", { fieldPath: `${ptr}/rejection` });
      } else {
        // After an eligibility BLOCKED: the reason matches a disclosed blockReason; an undisclosed
        // block may name none ("some blocks cannot lawfully be explained"), and then has no code to carry.
        const blocked = isRecord(application.eligibility) && application.eligibility.status === "BLOCKED" ? application.eligibility : undefined;
        const undisclosed = blocked !== undefined && typeof blocked.blockReason !== "string" && application.rejection.reason === undefined;
        for (const problem of kit.catalogue.errorProblems(application.rejection))
          if (!(undisclosed && /is not a registered code/.test(problem))) find("issuer.state-change", `the rejection: ${problem}`, { fieldPath: `${ptr}/rejection` });
        if (typeof application.rejection.reason !== "string" && !undisclosed) find("issuer.state-change", "the rejection names no reason from the governed RejectionReason enum (FD-ERR-04)", { fieldPath: `${ptr}/rejection/reason` });
        if (blocked && typeof blocked.blockReason === "string" && application.rejection.reason !== blocked.blockReason)
          find("issuer.state-change", `the application was BLOCKED for ${blocked.blockReason}, but the rejection's reason is ${String(application.rejection.reason)}`, { fieldPath: `${ptr}/rejection/reason` });
      }
    } else if (application.rejection !== undefined) {
      find("issuer.state-change", `a rejection is present on an application that is ${String(application.state)}, not REJECTED`, { fieldPath: `${ptr}/rejection` });
    }
    if (["REJECTED", "CANCELLED"].includes(String(application.state)) && fundsRealised(application.applicationId, before)) {
      find("issuer.state-change", `funds were realised for application ${String(application.applicationId)} and no deposit exists, so it moves to REFUND_PENDING (a refund trigger), never to ${String(application.state)} with the investor's money held`, { fieldPath: `${ptr}/state` });
    }
    if (!TERMINAL_STATES.includes(String(application.state))) {
      if (typeof application.obligedParty !== "string" || application.obligedParty.length === 0) {
        find("issuer.state-obligation", `${String(application.state)} names no obligedParty: every non-terminal state says who owes the next move`, { fieldPath: `${ptr}/obligedParty` });
      }
      if (typeof application.slaDeadline !== "string") {
        find("issuer.state-obligation", `${String(application.state)} names no slaDeadline: without one, nobody can tell when the state has overrun its SLA and an escalation is due`, { fieldPath: `${ptr}/slaDeadline` });
      } else if (!(Date.parse(application.slaDeadline) > Date.parse(String(ctx.timestamp)))) {
        find("issuer.state-obligation", `slaDeadline ${application.slaDeadline} has already passed when the state is pushed (${String(ctx.timestamp)})`, { fieldPath: `${ptr}/slaDeadline` });
      }
    }
  }

  function judgeActionRequired(m: Json): void {
    const actions: Json[] = Array.isArray(m.actionRequired) ? m.actionRequired : [];
    const reserved = reservedActionTypes(kit);
    const at = Date.parse(String(ctx.timestamp));
    actions.forEach((a, i) => {
      if (!isRecord(a)) return;
      if (reserved.includes(String(a.actionType))) {
        find("issuer.action-required", `actionType ${String(a.actionType)} is reserved: a reserved value is refused, never used`, { fieldPath: `/message/actionRequired/${i}/actionType` });
      }
      if (typeof a.deadline === "string" && !(Date.parse(a.deadline) > at)) {
        find("issuer.action-required", `the ${String(a.actionType)} deadline ${a.deadline} has already passed when it is raised`, { fieldPath: `/message/actionRequired/${i}/deadline` });
      }
    });
    if (!isRecord(m.application)) return;
    const types = actions.map((a) => String(a?.actionType));
    const stalled = new Set(["ACTION_REQUIRED"]);
    if (types.includes("COMPLETE_VKYC")) ["VERIFICATION_PENDING", "KYC_PENDING"].forEach((s) => stalled.add(s));
    if (types.includes("RE_QUOTE")) stalled.add("QUOTE_EXPIRED");
    if (!stalled.has(String(m.application.state))) {
      find("issuer.action-required", `an action required is a stall, not a failure: the application is ${String(m.application.state)}, where ${types.join(", ")} leaves it ${[...stalled].join(" or ")} (FD-STA-01)`, { fieldPath: "/message/application/state" });
    }
  }

  function judgeWithdrawal(req: MessageRecord, m: Json): void {
    const consentId = req.pathParams?.consentId;
    const granted = typeof consentId === "string" ? (state.engine.consents[consentId] as Json | undefined) : undefined;
    const c = m.consent;
    if (!isRecord(c)) return; // the schema reports it
    const rule = "issuer.withdrawal-consequences";
    if (c.consentId !== consentId) find(rule, `the callback states consent ${String(c.consentId)}, not ${String(consentId)}, the one withdrawn`, { fieldPath: "/message/consent/consentId" });
    if (c.state !== "WITHDRAWN") find(rule, `consent ${String(consentId)} is ${String(c.state)} once its withdrawal is accepted; it must be WITHDRAWN`, { fieldPath: "/message/consent/state" });
    if (granted) {
      if (c.purpose !== granted.purpose) find(rule, `the consent's purpose is ${String(c.purpose)}, but it was granted for ${String(granted.purpose)}`, { fieldPath: "/message/consent/purpose" });
      const sorted = (x: unknown) => (Array.isArray(x) ? [...x].map(String).sort() : []);
      if (!jsonEqual(sorted(c.dataCategories), sorted(granted.dataCategories))) find(rule, "the consent's data categories are not the ones it was granted for", { fieldPath: "/message/consent/dataCategories" });
    }
    const categories: string[] = Array.isArray(granted?.dataCategories) ? granted.dataCategories : Array.isArray(c.dataCategories) ? c.dataCategories : [];
    const consequences: Json[] = Array.isArray(m.consequences) ? m.consequences : [];
    const index = new Map<string, number>();
    consequences.forEach((q, i) => {
      if (!isRecord(q)) return;
      const where = `/message/consequences/${i}`;
      const category = String(q.dataCategory);
      if (!categories.includes(category)) find(rule, `an outcome for ${category}, which consent ${String(consentId)} never covered`, { fieldPath: `${where}/dataCategory` });
      if (index.has(category)) find(rule, `two outcomes for ${category}: each data category has exactly one`, { fieldPath: `${where}/dataCategory` });
      else index.set(category, i);
      if (OUTCOMES_NEEDING_BASIS.includes(String(q.outcome)) && !(typeof q.regulatoryBasis === "string" && q.regulatoryBasis.trim().length > 0)) {
        find(rule, `${category} is ${String(q.outcome)} but cites no regulatoryBasis: what is kept, or cannot be unwound, says under which obligation (FD-CON-05)`, { fieldPath: `${where}/regulatoryBasis` });
      }
      if (typeof q.retainedUntil === "string" && !(Date.parse(q.retainedUntil) > Date.parse(String(ctx.timestamp)))) {
        find(rule, `${category} is retained until ${q.retainedUntil}, which has already passed`, { fieldPath: `${where}/retainedUntil` });
      }
    });
    for (const category of categories) {
      if (!index.has(category)) find(rule, `no outcome for ${category}, a data category consent ${String(consentId)} covered: each one's consequence is stated`, { fieldPath: "/message/consequences" });
    }
    for (const w of Array.isArray(granted?.withdrawalConsequences) ? granted.withdrawalConsequences : []) {
      const expected = isRecord(w) ? WITHDRAWAL_OUTCOME[String(w.consequence)] : undefined;
      const i = isRecord(w) ? index.get(String(w.dataCategory)) : undefined;
      if (!expected || i === undefined) continue;
      const got = consequences[i]?.outcome;
      if (got !== expected) {
        find(rule, `${String(w.dataCategory)} was disclosed at capture as ${String(w.consequence)}, so its outcome is ${expected}, not ${String(got)} (FD-CON-07: the consequences are stated at capture, not discovered at withdrawal)`, { fieldPath: `/message/consequences/${i}/outcome` });
      }
    }
    if (granted && typeof consentId === "string" && c.state === "WITHDRAWN") {
      state = patchLedger(state, { consents: { ...state.engine.consents, [consentId]: { ...granted, state: "WITHDRAWN" } } });
    }
  }

  /**
   * The quote's figures against the spec's normative computation (Compounding), on the scheme's
   * basis as the workbench holds it: effectiveYield, and projectedMaturityAmount for a value date
   * that puts maturity on projectedMaturityDate (the quote does not state its value date).
   */
  function judgeArithmetic(quote: Json, ptr: string): void {
    const scheme = kit.fixtures.schemes.find((s) => s.schemeId === quote.schemeId) as Json | undefined;
    const basis = scheme?.compounding as CompoundingBasis | undefined;
    const rate = quote.interestRate?.value;
    if (!basis?.frequency || typeof rate !== "string" || typeof quote.payoutFrequency !== "string") return;
    const pf = quote.payoutFrequency as string;
    let want: string;
    try {
      want = effectiveYield(rate, basis, pf);
    } catch {
      return;
    }
    if (Number(quote.effectiveYield?.value) !== Number(want))
      find("quote.arithmetic", `effectiveYield ${String(quote.effectiveYield?.value)} is not ${want}, the yield of ${rate} % ${pf === "CUMULATIVE" ? `compounded ${basis.frequency}` : "paid out"}`, { fieldPath: `${ptr}/effectiveYield` });
    const maturityDate = String(quote.projectedMaturityDate);
    const from = istDate(new Date(Date.parse(String(quote.validFrom))));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(maturityDate) || !isRecord(quote.tenure) || !isRecord(quote.requestedAmount)) return;
    // The value date is not stated: try those near validFrom (T-1 to T+10, covering holidays and
    // cut-offs) whose tenure ends on projectedMaturityDate; the amount must match one of them.
    const candidates: string[] = [];
    for (let k = -1; k <= 10; k++) {
      const vd = addDays(from, k);
      if (addTenure(vd, quote.tenure as { duration: number; unit: string }) === maturityDate) candidates.push(vd);
    }
    if (!candidates.length) return;
    let principal: bigint;
    try {
      principal = toPaise(String(quote.requestedAmount.amount));
    } catch {
      return;
    }
    const sums = candidates.map((vd) => fromPaise(runInterest(principal, rate, basis, pf, vd, maturityDate).maturity));
    if (!sums.some((m) => moneyEqual(quote.projectedMaturityAmount, { amount: m, currency: "INR", minorUnits: 2 })))
      find("quote.arithmetic", `projectedMaturityAmount ${String(quote.projectedMaturityAmount?.amount)} is not the normative ${sums[0]} (${basis.frequency}, ${basis.dayCountConvention}, ${basis.roundingRule}, value date ${candidates[0]})`, {
        fieldPath: `${ptr}/projectedMaturityAmount`,
      });
  }

  async function judgeQuote(req: MessageRecord, quote: Json): Promise<void> {
    if (!isRecord(quote)) return; // the schema reports it
    const ptr = "/message/quote";
    const issuer = ctx.bpp_id;
    if (!(await verifyTermsDigest(quote))) find("quote.digest", "termsDigest is not the BLAKE2b-512 of the RFC 8785 form of the quote's binding members", { fieldPath: `${ptr}/termsDigest` });
    if (quote.issuerSubscriberId !== issuer) find("quote.issuer", `issuerSubscriberId ${String(quote.issuerSubscriberId)} is not the issuer that answered (${String(issuer)})`, { fieldPath: `${ptr}/issuerSubscriberId` });
    let keyId: { subscriberId: string; uniqueKeyId: string } | undefined;
    try {
      keyId = parseSignatureKeyId(String(quote.signatureKeyId));
    } catch (e) {
      find("quote.signature", (e as Error).message, { fieldPath: `${ptr}/signatureKeyId` });
    }
    if (keyId) {
      if (keyId.subscriberId !== issuer) find("quote.issuer", `signatureKeyId names ${keyId.subscriberId}, not the issuer that answered (${String(issuer)})`, { fieldPath: `${ptr}/signatureKeyId` });
      if (!kit.keyLookup) find("quote.signature", "the signature cannot be verified: no keyLookup is configured, and the judge fails closed", { fieldPath: `${ptr}/signature` });
      else {
        let key: string | undefined;
        try {
          key = await kit.keyLookup(keyId.subscriberId, keyId.uniqueKeyId);
        } catch (e) {
          find("quote.signature", `the Registry lookup of ${String(quote.signatureKeyId)} failed: ${(e as Error).message}`, { fieldPath: `${ptr}/signatureKeyId` });
        }
        if (key !== undefined) {
          let ok = false;
          try {
            ok = await verifyQuoteSignature(quote, key, { signedBytes: kit.signedBytes });
          } catch (e) {
            find("quote.signature", `the signing key for ${String(quote.signatureKeyId)} is unusable: ${(e as Error).message}`, { fieldPath: `${ptr}/signatureKeyId` });
          }
          if (!ok) find("quote.signature", `the signature does not verify over termsDigest with the key ${String(quote.signatureKeyId)}`, { fieldPath: `${ptr}/signature` });
        }
      }
    }
    const from = Date.parse(String(quote.validFrom));
    const till = Date.parse(String(quote.validTill));
    if (!(till - from >= MIN_QUOTE_VALIDITY_MS)) find("quote.validity-window", `validTill is ${Math.round((till - from) / 60000)} minutes after validFrom; the minimum is 30`, { fieldPath: `${ptr}/validTill` });
    const asked = messageOf(req.body);
    const terms = asked.depositTerms ?? {};
    if (quote.schemeId !== asked.schemeId) find("quote.terms", `the quote is for scheme ${String(quote.schemeId)}, not ${String(asked.schemeId)}`, { fieldPath: `${ptr}/schemeId` });
    if (!moneyEqual(quote.requestedAmount, terms.principal)) find("quote.terms", "requestedAmount is not the principal requested", { fieldPath: `${ptr}/requestedAmount` });
    if (!jsonEqual(quote.tenure, terms.tenure)) find("quote.terms", "the tenure is not the one requested", { fieldPath: `${ptr}/tenure` });
    if (quote.payoutFrequency !== terms.payoutFrequency) find("quote.terms", "the payout frequency is not the one requested", { fieldPath: `${ptr}/payoutFrequency` });
    judgeArithmetic(quote, ptr);
    const prior = state.quotes[String(quote.quoteId)];
    if (prior && !jsonEqual(prior.quote, quote)) {
      find("quote.terms", `quoteId ${String(quote.quoteId)} was already issued with different terms; a quoteId is never reused`, { fieldPath: `${ptr}/quoteId` });
      return;
    }
    const record: QuoteRecord = {
      quoteId: String(quote.quoteId),
      origin: "received",
      quote: structuredClone(quote) as JsonObject,
      termsDigest: structuredClone(quote.termsDigest) as { algorithm: string; value: string },
      validFrom: String(quote.validFrom),
      validTill: String(quote.validTill),
      issuerSubscriberId: String(quote.issuerSubscriberId),
      recordedAt: kit.timestamp(),
    };
    if (messageId) record.messageId = messageId;
    if (typeof quote.previousQuoteId === "string") record.previousQuoteId = quote.previousQuoteId;
    if (typeof asked.applicationId === "string") record.applicationId = asked.applicationId;
    state = putQuote(state, record);
    // A re-quote within an application: the application is now on the new quote. A re-quote is
    // a change, so the answer states the version it moved the application to; the highest wins.
    const app = typeof asked.applicationId === "string" ? state.applications[asked.applicationId] : undefined;
    if (app) {
      const stated = correlationOf(body).applicationVersion;
      const version = Number.isInteger(stated) && stated > app.version ? (stated as number) : app.version;
      state = putApplication(state, { ...app, version, quoteId: record.quoteId, quoteDigest: record.termsDigest.value, updatedAt: kit.timestamp() });
    }
  }

  function judgePayment(payment: Json, ptr: string): void {
    const app = typeof payment.applicationId === "string" ? state.applications[payment.applicationId] : undefined;
    const quote = app?.quoteId ? state.quotes[app.quoteId] : undefined;
    if (quote && !moneyEqual(payment.amount, (quote.quote as Json).requestedAmount)) {
      find("payment.amount", `the payment instruction's amount ${String(payment.amount?.amount)} is not the quoted principal`, { fieldPath: `${ptr}/amount` });
    }
    if (typeof payment.paymentInstructionId === "string") {
      state = patchLedger(state, { payments: { ...state.engine.payments, [payment.paymentInstructionId]: structuredClone(payment) as JsonObject } });
    }
  }

  /** The binding guarantee: the deposit carries the quote's terms, unchanged. */
  function judgeDeposit(deposit: Json, ptr: string): void {
    const app = typeof deposit.applicationId === "string" ? state.applications[deposit.applicationId] : undefined;
    const quoteId = typeof deposit.quoteId === "string" ? deposit.quoteId : app?.quoteId;
    const quote = quoteId ? state.quotes[quoteId] : undefined;
    if (!quote) find("deposit.quoted-terms", `the deposit names quote ${String(quoteId)}, which the workbench never received`, { fieldPath: `${ptr}/quoteId` });
    else {
      const q = quote.quote as Json;
      if (app?.quoteId && deposit.quoteId !== app.quoteId) find("deposit.quoted-terms", `the deposit is on quote ${String(deposit.quoteId)}, not the application's ${app.quoteId}`, { fieldPath: `${ptr}/quoteId` });
      const checks: [string, boolean][] = [
        ["principal", deposit.originalPrincipal ? moneyEqual(deposit.originalPrincipal, q.requestedAmount) : moneyEqual(deposit.principal, q.requestedAmount)],
        ["rate", jsonEqual(deposit.rate, q.interestRate)],
        ["effectiveYield", jsonEqual(deposit.effectiveYield, q.effectiveYield)],
        ["tenure", jsonEqual(deposit.tenure, q.tenure)],
        ["payoutFrequency", deposit.payoutFrequency === undefined || deposit.payoutFrequency === q.payoutFrequency],
        ["maturityDate", deposit.maturityDate === q.projectedMaturityDate],
        ["maturityAmount", moneyEqual(deposit.maturityAmount, q.projectedMaturityAmount)],
        ["prematureWithdrawalTerms", jsonEqual(deposit.prematureWithdrawalTerms, q.prematureWithdrawalTerms)],
        ["partialWithdrawalTerms", q.partialWithdrawalTerms === undefined || jsonEqual(deposit.partialWithdrawalTerms, q.partialWithdrawalTerms)],
        ["quoteDigest", deposit.quoteDigest === undefined || jsonEqual(deposit.quoteDigest, quote.termsDigest)],
        ["rateCardId", deposit.rateCardId === undefined || deposit.rateCardId === q.rateCardId],
      ];
      for (const [field, ok] of checks) {
        if (!ok) find("deposit.quoted-terms", `deposit.${field} is not the quote's`, { fieldPath: `${ptr}/${field === "principal" && deposit.originalPrincipal ? "originalPrincipal" : field}` });
      }
    }
    if (typeof deposit.depositId === "string" && !state.deposits[deposit.depositId]) {
      const record = {
        depositId: deposit.depositId,
        state: String(deposit.state),
        events: [],
        snapshot: structuredClone(deposit) as JsonObject,
        updatedAt: kit.timestamp(),
      } as Parameters<typeof putDeposit>[1];
      if (typeof deposit.applicationId === "string") record.applicationId = deposit.applicationId;
      if (quoteId) record.quoteId = quoteId;
      if (isRecord(deposit.quoteDigest) && typeof deposit.quoteDigest.value === "string") record.quoteDigest = deposit.quoteDigest.value;
      state = putDeposit(state, record);
    }
  }

  function judgeActionContent(msg: Json): void {
    if (isRecord(msg.paymentInstruction)) judgePayment(msg.paymentInstruction, "/message/paymentInstruction");
    if (isRecord(msg.deposit)) judgeDeposit(msg.deposit, "/message/deposit");
    if (isRecord(msg.kycAssertion) && isRecord(msg.application)) {
      const parties: Json[] = Array.isArray(msg.application.parties) ? msg.application.parties : [];
      if (!parties.some((p) => p.partyId === msg.kycAssertion.partyId)) {
        find("issuer.application-consistent", `the KYC assertion is for party ${String(msg.kycAssertion.partyId)}, who is not on the application`, { fieldPath: "/message/kycAssertion/partyId" });
      }
    }
  }
}

/** Two answers are the same answer when they differ in nothing but `context.timestamp`. */
function sameAnswer(a: Json, b: Json): boolean {
  const strip = (x: Json) => (isRecord(x) && isRecord(x.context) ? { ...x, context: { ...x.context, timestamp: null } } : x);
  return jsonEqual(strip(a), strip(b));
}

// ── draft: the investor app's requests ───────────────────────────────────────

interface Drafted {
  state: FdState;
  body: Json;
  pathParams: Record<string, string>;
  expectError?: string;
}

function counterpartyFor(kit: Kit, state: FdState, req: DraftRequest): [FdState, Endpoint] {
  const named = req.counterparty ?? state.engine.counterparty ?? kit.defaultCounterparty;
  if (!named) throw new EngineError("the issuer under test is not known: pass counterparty in the draft request or the engine config");
  if (!state.engine.counterparty || req.counterparty) state = patchLedger(state, { counterparty: { subscriberId: named.subscriberId, subscriberUri: named.subscriberUri } });
  return [state, named];
}

/** The application this transaction is about, as the app holds it. */
function currentApplication(state: FdState): ApplicationRecord | undefined {
  const id = state.engine.mintedApplicationId;
  if (id && state.applications[id]) return state.applications[id];
  const apps = Object.values(state.applications);
  return apps[apps.length - 1];
}

function currentQuote(state: FdState, app: ApplicationRecord | undefined): QuoteRecord | undefined {
  if (app?.quoteId && state.quotes[app.quoteId]) return state.quotes[app.quoteId];
  const received = Object.values(state.quotes).filter((q) => q.origin === "received");
  return received.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))[received.length - 1];
}

function needs<T>(value: T | undefined, what: string, action: string): T {
  if (value === undefined || value === null) throw new EngineError(`${action} cannot be drafted yet: ${what}`);
  return value;
}

function consentFor(state: FdState, purpose: string): string | undefined {
  return Object.values(state.engine.consents).find((c) => c.purpose === purpose && c.state === "GRANTED")?.consentId as string | undefined;
}

export async function investorDraft(kit: Kit, stateIn: FdState, route: FdRoute, req: DraftRequest): Promise<Drafted> {
  if (route.caller !== "INVESTOR_APP") throw new EngineError(`as INVESTOR_APP the workbench does not send ${route.action}`);
  let state = stateIn;
  const inputs = req.userInputs ?? {};
  const scenario = req.scenario ?? {};
  // A step sent to be refused for want of consent goes without one: a consent id never granted.
  const noConsent = /CONSENT/.test(String(refusalExpectation(scenario.expectRefusal) ?? ""));
  const consentOr = (id: string | undefined, what: string): string => id ?? (noConsent ? kit.mint("CNS") : needs<string>(undefined, what, route.action));
  const toIndex = route.callee === "INDEX";
  let bpp: Endpoint | null = null;
  if (toIndex) {
    const index = req.counterparty ?? (inputs.index as Endpoint | undefined) ?? null;
    if (index) bpp = index;
    else if (route.action !== "discovery_schemes_query") [state, bpp] = counterpartyFor(kit, state, req);
  } else {
    [state, bpp] = counterpartyFor(kit, state, req);
  }
  let transactionId: string;
  [state, transactionId] = transactionIdFor(kit, state);
  const fixtures = kit.fixtures.investor;
  const app = currentApplication(state);
  const quote = currentQuote(state, app);
  let applicationId = app?.applicationId ?? state.engine.mintedApplicationId ?? undefined;
  const mintApplicationId = () => {
    if (!applicationId) {
      applicationId = kit.mint("APP");
      state = patchLedger(state, { mintedApplicationId: applicationId });
    }
    return applicationId;
  };

  let message: Json = {};
  let correlation: Json = {};
  let pathParams: Record<string, string> = {};
  let expectError: string | undefined = typeof scenario.expectError === "string" ? scenario.expectError : undefined;
  const guarded = (): Json => {
    const held = needs(app, "no application has been created", route.action);
    const c: Json = { applicationId: held.applicationId };
    if (held.quoteId) c.quoteId = held.quoteId;
    let version = held.version;
    if (scenario.staleVersion !== undefined && scenario.staleVersion !== false) {
      version = typeof scenario.staleVersion === "number" ? scenario.staleVersion : held.version > 1 ? held.version - 1 : held.version + 1;
      expectError ??= "FD-PROTOCOL-0011";
    }
    c.applicationVersion = version;
    pathParams = { applicationId: held.applicationId };
    return c;
  };
  const echoedDigest = async (): Promise<Json> => {
    const q = needs(quote, "no quote has been received", route.action);
    if (!scenario.wrongDigest) return structuredClone(q.termsDigest);
    expectError ??= "FD-PRODUCT-0011";
    const replaced = q.previousQuoteId ? state.quotes[q.previousQuoteId] : undefined;
    if (replaced) return structuredClone(replaced.termsDigest);
    return computeTermsDigest({ ...(q.quote as Json), quoteId: `${q.quoteId}-NOT-THIS-ONE` });
  };

  switch (route.action) {
    case "discovery_schemes_query": {
      const selection = fixtures.selection;
      message = {
        filters: (inputs.filters as Json) ?? {
          tenureFrom: selection.depositTerms.tenure,
          tenureTo: selection.depositTerms.tenure,
          amount: selection.depositTerms.principal,
          customerCategory: selection.customerCategory ?? "GENERAL",
          payoutFrequency: selection.depositTerms.payoutFrequency,
          callableOnly: true,
        },
        sort: (inputs.sort as string | undefined) ?? "EFFECTIVE_YIELD_DESC",
        page: { pageNumber: 1, pageSize: 25 },
      };
      break;
    }
    case "quote_request": {
      const selection = { ...fixtures.selection, ...((inputs.selection as Json) ?? {}) };
      const depositTerms = structuredClone((inputs.depositTerms as Json) ?? selection.depositTerms);
      // A flow may quote another payout frequency (a non-cumulative variant) on the same selection.
      if (typeof inputs.payoutFrequency === "string" && depositTerms) depositTerms.payoutFrequency = inputs.payoutFrequency;
      message = { schemeId: (inputs.schemeId as string | undefined) ?? selection.schemeId, depositTerms };
      const category = (inputs.customerCategory as string | undefined) ?? selection.customerCategory;
      if (category) message.customerCategory = category;
      const requote = inputs.requote === true || (app !== undefined && app.state === "QUOTE_EXPIRED");
      if (requote && app && quote) {
        message.previousQuoteId = quote.quoteId;
        message.applicationId = app.applicationId;
        correlation = { applicationId: app.applicationId, quoteId: quote.quoteId };
      }
      break;
    }
    case "consent_grant": {
      const id = mintApplicationId();
      const purposes = (inputs.purposes as string[] | undefined) ?? fixtures.consents.map((c) => String(c.purpose));
      const now = kit.now();
      message = {
        consents: fixtures.consents
          .filter((t) => purposes.includes(String(t.purpose)))
          .map((t) => {
            const { validity, ...template } = structuredClone(t) as Json;
            const consent: Json = {
              consentId: kit.mint("CNS"),
              applicationId: id,
              ...template,
              grantedTo: (bpp as Endpoint).subscriberId,
              validFrom: istTimestamp(now),
              validUntil: istTimestamp(addDuration(now, validity ?? "P1D")),
              capturedBy: kit.self.subscriberId,
              capturedAt: istTimestamp(now),
              evidenceRef: kit.mint("EVD"),
              dataFiduciary: (bpp as Endpoint).subscriberId,
            };
            return consent;
          }),
      };
      correlation = { applicationId: id };
      break;
    }
    case "application_create": {
      const q = needs(quote, "no quote has been received", route.action);
      const id = mintApplicationId();
      const qq = q.quote as Json;
      const holder = fixtures.holder as Json;
      const selection = fixtures.selection;
      message = {
        application: {
          applicationId: id,
          state: "DRAFT",
          quoteId: q.quoteId,
          schemeId: qq.schemeId,
          issuerSubscriberId: (bpp as Endpoint).subscriberId,
          investorAppSubscriberId: kit.self.subscriberId,
          parties: [
            {
              partyId: holder.partyId,
              role: holder.role,
              entityClass: holder.entityClass,
              residencyStatus: holder.residencyStatus,
              name: holder.name,
              holdingPattern: holder.holdingPattern,
              operatorAuthority: holder.operatorAuthority,
            },
          ],
          depositTerms: {
            principal: structuredClone(qq.requestedAmount),
            tenure: structuredClone(qq.tenure),
            payoutFrequency: qq.payoutFrequency,
            // The flow's own maturity instruction (renew, credit to account…) where the step names one.
            maturityInstruction: structuredClone((inputs.maturityInstruction as Json) ?? (selection.depositTerms as Json).maturityInstruction),
          },
          consents: [],
          createdAt: kit.timestamp(),
          expiresAt: q.validTill,
        },
      };
      correlation = { applicationId: id, quoteId: q.quoteId };
      break;
    }
    case "eligibility_check":
      correlation = guarded();
      message = { consentId: consentOr(consentFor(state, "ELIGIBILITY_CHECK"), "no ELIGIBILITY_CHECK consent was granted"), identifiers: structuredClone(fixtures.identifiers) };
      break;
    case "party_submit": {
      correlation = guarded();
      // A resubmission that answers an open ActionRequired is a correction (it does not restart the application).
      const correcting = typeof inputs.isCorrection === "boolean" ? inputs.isCorrection : app?.state === "ACTION_REQUIRED";
      message = { isCorrection: correcting, parties: [structuredClone(fixtures.holder)], fatcaCrsDeclaration: structuredClone(fixtures.fatcaCrsDeclaration) };
      break;
    }
    case "consent_withdraw": {
      // The grantor withdraws one consent the app captured: by consentId, or the GRANTED one of a purpose.
      const purpose = (inputs.purpose as string | undefined) ?? "DEPOSIT_BOOKING";
      const consentId = needs((inputs.consentId as string | undefined) ?? consentFor(state, purpose), `no GRANTED ${purpose} consent is held`, route.action);
      const consent = needs(state.engine.consents[consentId] as Json | undefined, `consent ${consentId} is not held`, route.action);
      pathParams = { consentId };
      if (typeof consent.applicationId === "string") correlation = { applicationId: consent.applicationId };
      message = { withdrawnBy: (inputs.withdrawnBy as string | undefined) ?? consent.grantedBy, withdrawnAt: kit.timestamp(), reason: (inputs.reason as string | undefined) ?? "The investor withdrew this consent in the app." };
      break;
    }
    case "kyc_initiate":
      correlation = guarded();
      message = {
        partyId: (fixtures.holder as Json).partyId,
        method: (inputs.method as string | undefined) ?? "ISSUER_HOSTED",
        consentId: consentOr(consentFor(state, "KYC"), "no KYC consent was granted"),
        redirectUrl: `${kit.self.subscriberUri.replace(/\/$/, "")}/kyc/return`,
      };
      if (inputs.vkycRequested === true) message.vkycRequested = true;
      break;
    case "kyc_assertion_submit":
      correlation = guarded();
      message = {
        kycAssertion: {
          assertionId: kit.mint("KYC"),
          partyId: (fixtures.holder as Json).partyId,
          method: "CKYC_LOOKUP",
          performedBy: kit.self.subscriberId,
          performedAt: kit.timestamp(),
          referenceNumber: (inputs.referenceNumber as string | undefined) ?? "CKYC-00000000000001",
          status: "COMPLETED",
        },
      };
      break;
    case "account_link":
      correlation = guarded();
      message = {
        account: structuredClone((inputs.account as Json) ?? fixtures.fundingAccount),
        consentId: needs(consentFor(state, "ACCOUNT_VERIFICATION"), "no ACCOUNT_VERIFICATION consent was granted", route.action),
        verificationMethodRequested: (inputs.verificationMethod as string | undefined) ?? "PENNY_DROP",
      };
      break;
    case "nominee_register":
      correlation = guarded();
      if (inputs.noNominee === true) {
        message = { noNomineeDeclaration: { declaredAt: kit.timestamp(), capturedBy: kit.self.subscriberId, declarationTextVersion: "no-nominee-text-v1.0-en-IN" } };
      } else {
        message = structuredClone((inputs.nomination as Json) ?? fixtures.nomination);
        message.capture = { ...message.capture, capturedAt: kit.timestamp(), capturedBy: kit.self.subscriberId };
      }
      break;
    case "application_confirm": {
      correlation = guarded();
      const q = needs(quote, "no quote has been received", route.action);
      const qq = q.quote as Json;
      const snapshot = app?.snapshot as Json | undefined;
      message = {
        quoteId: q.quoteId,
        quoteDigest: await echoedDigest(),
        depositTerms: {
          principal: structuredClone(qq.requestedAmount),
          tenure: structuredClone(qq.tenure),
          payoutFrequency: qq.payoutFrequency,
          maturityInstruction: structuredClone(snapshot?.depositTerms?.maturityInstruction ?? (fixtures.selection.depositTerms as Json).maturityInstruction),
        },
        confirmedAt: kit.timestamp(),
        termsVersionPresented: fixtures.termsVersionPresented,
      };
      break;
    }
    case "payment_instruct": {
      correlation = guarded();
      const q = needs(quote, "no quote has been received", route.action);
      message = {
        paymentInstruction: {
          paymentInstructionId: kit.mint("PAY"),
          applicationId: correlation.applicationId,
          mode: (inputs.paymentMode as string | undefined) ?? fixtures.paymentMode,
          amount: structuredClone((q.quote as Json).requestedAmount),
          state: "INITIATED",
          sourceAccount: structuredClone(fixtures.paymentSource),
          initiatedAt: kit.timestamp(),
        },
        quoteDigest: await echoedDigest(),
      };
      break;
    }
    case "payment_report": {
      correlation = guarded();
      const paymentId = needs((app?.snapshot as Json | undefined)?.paymentInstructionId ?? Object.keys(state.engine.payments).pop(), "no payment instruction exists", route.action);
      message = {
        paymentInstructionId: paymentId,
        providerOutcome: {
          state: (inputs.paymentState as string | undefined) ?? "REALISED",
          providerReference: (inputs.providerReference as string | undefined) ?? `UTR${kit.mint("X").slice(2, 14)}`,
          reportedAt: kit.timestamp(),
        },
      };
      break;
    }
    case "application_cancel":
      correlation = guarded();
      message = { cancelledBy: (inputs.cancelledBy as string | undefined) ?? "INVESTOR", reason: (inputs.reason as string | undefined) ?? "INVESTOR_ABANDONED" };
      break;
    case "kyc_status_read": {
      const selection = fixtures.selection;
      pathParams = { issuerSubscriberId: (bpp as Endpoint).subscriberId };
      message = {
        consentId: consentOr(consentFor(state, "KYC") ?? consentFor(state, "ELIGIBILITY_CHECK"), "no KYC or ELIGIBILITY_CHECK consent was granted"),
        identifiers: structuredClone(fixtures.identifiers),
        schemeId: selection.schemeId,
        contemplatedAmount: structuredClone((selection.depositTerms as Json).principal),
        contemplatedTenure: structuredClone((selection.depositTerms as Json).tenure),
      };
      if (applicationId) correlation = { applicationId };
      break;
    }
    case "application_read":
    case "payment_read":
      pathParams = { applicationId: needs((inputs.applicationId as string | undefined) ?? app?.applicationId, "no application has been created", route.action) };
      correlation = { applicationId: pathParams.applicationId };
      break;
    case "application_resume": {
      // The resumeToken the issuer put on the application, exchanged for its state and next step.
      const held = needs(app, "no application has been created", route.action);
      pathParams = { applicationId: held.applicationId };
      correlation = { applicationId: held.applicationId };
      message = { resumeToken: needs((inputs.resumeToken as string | undefined) ?? ((held.snapshot as Json)?.resumeToken as string | undefined), "the application carries no resumeToken", route.action) };
      break;
    }
    case "deposit_read":
    case "deposit_events_read":
    case "deposit_accrual_read":
    case "document_list":
      // A read sent to an undeclared group is refused whatever it names: no deposit is needed.
      pathParams = { depositId: needs((inputs.depositId as string | undefined) ?? app?.depositId ?? Object.keys(state.deposits).pop() ?? (scenario.undeclaredGroup ? "FD-NOT-HELD" : undefined), "no deposit is held", route.action) };
      correlation = { depositId: pathParams.depositId };
      break;
    case "quote_read":
      pathParams = { quoteId: needs((inputs.quoteId as string | undefined) ?? quote?.quoteId, "no quote has been received", route.action) };
      correlation = { quoteId: pathParams.quoteId };
      break;
    case "discovery_scheme_read":
      pathParams = { schemeId: (inputs.schemeId as string | undefined) ?? fixtures.selection.schemeId };
      break;
    case "discovery_ratecard_read":
      pathParams = { rateCardId: needs((inputs.rateCardId as string | undefined) ?? ((quote?.quote as Json | undefined)?.rateCardId as string | undefined), "no rate card is named", route.action) };
      break;
    case "discovery_capability_read":
      pathParams = { subscriberId: (inputs.subscriberId as string | undefined) ?? (bpp as Endpoint | null)?.subscriberId ?? kit.fixtures.homeIssuer };
      break;
    // After booking: servicing requests, documents and grievances are drafted in servicing.ts.
    case "servicing_request_preview":
    case "servicing_request_create":
    case "servicing_request_read":
    case "document_read":
    case "grievance_raise":
    case "grievance_update":
    case "grievance_read": {
      const d = investorServicingDraft(kit, state, route.action, inputs);
      state = d.state;
      message = d.message;
      pathParams = d.pathParams;
      correlation = d.correlation;
      break;
    }
    default:
      throw new EngineError(`${route.action} is not drafted by this engine version`);
  }

  // A step sent to break a declared field constraint (scenario.fieldLimit, the constraint itself).
  if (isRecord(scenario.fieldLimit) && !breakFieldLimit(message, scenario.fieldLimit as unknown as FieldConstraint))
    throw new EngineError(`${route.action} carries no ${String(scenario.fieldLimit.field)} to break`);

  const ends = { bap: kit.self, bpp: toIndex && route.action === "discovery_schemes_query" && !bpp ? null : bpp };
  const context = newContext(kit, route.action, ends, transactionId);
  const body: Json =
    route.method === "GET"
      ? // A GET carries no body; this is the internal frame fd-gate (mock mode) reads and strips (M2-DESIGN §3).
        { context: { ...context, ttl: "PT30S" }, fdEnvelope: newEnvelope(kit, route, "request", { ...correlation }), message: { pathParams: { ...pathParams }, query: (inputs.query as Json) ?? {} } }
      : { context, fdEnvelope: newEnvelope(kit, route, "request", correlation), message };
  if (expectError && typeof context.message_id === "string") state = patchLedger(state, { expectations: { ...state.engine.expectations, [context.message_id]: expectError } });
  const out: Drafted = { state, body, pathParams };
  if (expectError) out.expectError = expectError;
  return out;
}

// ── sent ─────────────────────────────────────────────────────────────────────

/**
 * The refusal a request the workbench sent must get: drafted (`expectError`), or implied by what
 * it carries — a version other than the highest seen (FD-PROTOCOL-0011), a digest other than the
 * current quote's (FD-PRODUCT-0011).
 */
export function deducedExpectation(kit: Kit, state: FdState, route: FdRoute, body: Json): string | undefined {
  if (route.versionGuard !== "application") return undefined;
  const corr = correlationOf(body);
  const app = typeof corr.applicationId === "string" ? state.applications[corr.applicationId] : undefined;
  if (!app) return undefined;
  if (corr.applicationVersion !== app.version) return "FD-PROTOCOL-0011";
  if (["application_confirm", "payment_instruct"].includes(route.action)) {
    const echoed = messageOf(body).quoteDigest;
    if (app.quoteDigest && (!isRecord(echoed) || echoed.value !== app.quoteDigest)) return "FD-PRODUCT-0011";
  }
  // A party's identifiers are established when the issuer first accepts them (FD-IDN-06): a
  // party_submit that supplies a different value must be refused with FD-PROTOCOL-0012. Deduced
  // from the bodies alone, so a judge replaying a recording infers it as the live one was told.
  if (route.action === "party_submit") {
    const accepted = acceptedIdentifiers(state, app.applicationId);
    for (const party of Array.isArray(messageOf(body).parties) ? (messageOf(body).parties as Json[]) : []) {
      for (const id of Array.isArray(party?.identifiers) ? (party.identifiers as Json[]) : []) {
        const held = accepted[String(party.partyId)]?.[String(id?.type)];
        if (held !== undefined && typeof id?.value === "string" && id.value !== held) return "FD-PROTOCOL-0012";
      }
    }
  }
  void kit;
  return undefined;
}

/**
 * The identifier values the issuer has accepted for each party of an application, by partyId and
 * identifier type: those of every party_submit the workbench sent whose callback carried no error.
 */
function acceptedIdentifiers(state: FdState, applicationId: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const sentMsg of state.engine.messages) {
    if (sentMsg.direction !== "out" || sentMsg.action !== "party_submit" || sentMsg.applicationId !== applicationId || sentMsg.replayOf !== undefined) continue;
    const answer = state.engine.messages.find((m) => m.direction === "in" && m.action === "on_party_submit" && m.inReplyTo === sentMsg.messageId);
    if (!answer || isRecord(messageOf(answer.body).error)) continue;
    for (const party of Array.isArray(messageOf(sentMsg.body).parties) ? (messageOf(sentMsg.body).parties as Json[]) : []) {
      for (const id of Array.isArray(party?.identifiers) ? (party.identifiers as Json[]) : []) {
        if (typeof id?.value !== "string") continue;
        const ids = (out[String(party.partyId)] ??= {});
        ids[String(id.type)] ??= id.value;
      }
    }
  }
  return out;
}

/** Records the business state a request the workbench sent as investor app implies. */
export function investorSent(kit: Kit, stateIn: FdState, route: FdRoute, body: Json): FdState {
  let state = stateIn;
  const msg = messageOf(body);
  const ctx = contextOf(body);
  if (route.action === "application_create" && isRecord(msg.application)) {
    const a = msg.application as Json;
    if (!state.applications[a.applicationId]) {
      const quote = state.quotes[a.quoteId];
      const record: ApplicationRecord = {
        applicationId: a.applicationId,
        version: 0,
        state: "DRAFT",
        established: {},
        bapId: kit.self.subscriberId,
        snapshot: structuredClone(a),
        updatedAt: kit.timestamp(),
      };
      if (typeof a.quoteId === "string") record.quoteId = a.quoteId;
      if (quote) record.quoteDigest = quote.termsDigest.value;
      if (typeof ctx.bpp_id === "string") record.bppId = ctx.bpp_id;
      state = putApplication(state, record);
    }
    if (!state.engine.mintedApplicationId) state = patchLedger(state, { mintedApplicationId: a.applicationId });
  }
  if (route.action === "consent_grant") {
    const consents = { ...state.engine.consents };
    for (const c of Array.isArray(msg.consents) ? msg.consents : []) if (isRecord(c) && typeof c.consentId === "string") consents[c.consentId] = structuredClone(c) as JsonObject;
    state = patchLedger(state, { consents });
  }
  if (route.action === "payment_instruct" && isRecord(msg.paymentInstruction)) {
    const pi = msg.paymentInstruction as Json;
    state = patchLedger(state, { payments: { ...state.engine.payments, [pi.paymentInstructionId]: structuredClone(pi) } });
  }
  return state;
}

/** Re-sends: the last message the workbench sent for the action, or the one with a given id. */
export function retryOf(state: FdState, action: string, retry: true | string): MessageRecord {
  const m = typeof retry === "string" ? lastSent(state, action, retry) : lastSent(state, action);
  if (!m) throw new EngineError(`there is no earlier ${action}${typeof retry === "string" ? ` ${retry}` : ""} to retry`);
  return m;
}

export { durationMs };
