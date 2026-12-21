/**
 * After booking: servicing requests (with withdrawal previews), documents, grievances and the
 * deposit's lifecycle events, on both sides.
 *
 * The bodies start from the spec's own examples (`components.examples`), which are schema-valid
 * and consistent with each other, with every identifier, date and party replaced by the session's,
 * and every money figure computed by the normative interest computation (interest.ts).
 */
import { isRecord } from "../json.js";
import { putDeposit, putGrievance, putServicingRequest, type DepositRecord } from "../state.js";
import { runInterest, type CompoundingBasis } from "./interest.js";
import { EngineError, contextOf, correlationOf, fdError, messageOf, newContext, newEnvelope, type Kit } from "./kit.js";
import { fromPaise, inr, toPaise } from "./money.js";
import type { FdRoute } from "../routes.js";
import type { Endpoint, FdState, MessageRecord } from "./state.js";
import { addDays, addTenure, istDate, istTimestamp, addDuration } from "./time.js";
import type { DraftRequest } from "./types.js";

interface Drafted {
  state: FdState;
  body: Json;
  pathParams: Record<string, string>;
}

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Servicing actions answered SYNC, in the HTTP response. */
export const SERVICING_SYNC = new Set(["servicing_request_preview", "servicing_request_read", "document_list", "document_read", "deposit_events_read", "grievance_read"]);
/** Callbacks the issuer sends to answer an ASYNC servicing or grievance request. */
export const SERVICING_CALLBACKS = new Set(["on_servicing_request", "on_grievance_raise", "on_grievance_update"]);
/** Webhooks the issuer sends unprompted: the deposit's lifecycle events and SLA breaches. */
export const SERVICING_WEBHOOKS = new Set(["on_lifecycle_event", "on_sla_escalation"]);
/** Requests the investor app drafts through investorServicingDraft. */
export const SERVICING_REQUESTS = new Set(["servicing_request_preview", "servicing_request_create", "servicing_request_read", "document_read", "grievance_raise", "grievance_update", "grievance_read"]);

/** The message of a spec example, cloned. */
export function example(kit: Kit, name: string): Json {
  const ex = (kit.spec as Json)?.components?.examples?.[name]?.value;
  if (!isRecord(ex)) throw new EngineError(`the spec has no example ${name}`);
  return structuredClone(ex.message ?? ex);
}

/** The newest value `pick` finds in a message body of this transaction, newest first. */
export function latest<T>(state: FdState, pick: (body: Json, m: MessageRecord) => T | undefined): T | undefined {
  for (let i = state.engine.messages.length - 1; i >= 0; i--) {
    const m = state.engine.messages[i] as MessageRecord;
    const v = pick(m.body as Json, m);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** The HOLDER's partyId from the booked application, the party that requests servicing. */
const holderOf = (state: FdState): string => {
  for (const app of Object.values(state.applications)) {
    const holder = ((app.snapshot as Json)?.parties ?? []).find((p: Json) => p.role === "HOLDER");
    if (holder?.partyId) return String(holder.partyId);
  }
  return "PTY-1";
};

/** The deposit named, or the latest one held when none is named. */
function heldDeposit(state: FdState, id: unknown): DepositRecord {
  const dep = typeof id === "string" ? state.deposits[id] : Object.values(state.deposits).pop();
  if (!dep) throw new EngineError(`no deposit ${typeof id === "string" ? id : ""} is held`.replace("  ", " "));
  return dep;
}

/** The spec example each servicing request type's payload starts from. */
const SERVICING_EXAMPLE: Record<string, string> = {
  MATURITY_INSTRUCTION_UPDATE: "ServicingRequestMaturityInstruction",
  NOMINEE_UPDATE: "ServicingRequestNomineeUpdate",
  PAYOUT_ACCOUNT_CHANGE: "ServicingRequestPayoutAccountChange",
  PREMATURE_FULL_WITHDRAWAL: "ServicingRequestPrematureFullWithdrawal",
  PARTIAL_WITHDRAWAL: "ServicingRequestPartialWithdrawal",
  DOCUMENT_REQUEST: "ServicingRequestDocumentRequest",
  TAX_DECLARATION_SUBMIT: "ServicingRequestTaxDeclaration",
};

// ── the investor app's requests ──

/** A drafted investor request: the message body, its path parameters and the envelope's correlation. */
export interface InvestorDrafted {
  state: FdState;
  message: Json;
  pathParams: Record<string, string>;
  correlation: Json;
}

/**
 * The investor app's servicing, document and grievance requests. A withdrawal defaults to
 * PREMATURE_FULL_WITHDRAWAL and cites the latest preview the issuer gave.
 */
export function investorServicingDraft(kit: Kit, stateIn: FdState, action: string, inputs: Record<string, unknown>): InvestorDrafted {
  let state = stateIn;
  const depositId = (): string => heldDeposit(state, inputs.depositId).depositId;
  const requestType = String(inputs.requestType ?? "PREMATURE_FULL_WITHDRAWAL");
  switch (action) {
    case "servicing_request_preview": {
      const id = depositId();
      const message: Json = { requestType };
      if (requestType === "PARTIAL_WITHDRAWAL") message.amount = partialAmount(state, id);
      if (requestType === "PREMATURE_FULL_WITHDRAWAL" || requestType === "PARTIAL_WITHDRAWAL") message.withdrawalBasis = "STANDARD";
      return { state, message, pathParams: { depositId: id }, correlation: { depositId: id } };
    }
    case "servicing_request_create": {
      // A request sent to be refused (an undeclared type or group) needs no deposit of its own.
      const id = (inputs.depositId as string | undefined) ?? Object.keys(state.deposits).pop() ?? "FD-NOT-HELD";
      const ex = SERVICING_EXAMPLE[requestType];
      const payload: Json = ex ? structuredClone(example(kit, ex).servicingRequest?.payload ?? {}) : {};
      const previewId = latest(state, (b) => messageOf(b)?.closurePreview?.previewId as string | undefined);
      // A withdrawal cites the preview it accepts; PRV-NONE (no preview yet) is refused by the issuer.
      if (payload.prematureWithdrawal) {
        payload.prematureWithdrawal = { previewId: previewId ?? "PRV-NONE", requestedClosureDate: istDate(kit.now()), withdrawalBasis: "STANDARD" };
      }
      if (payload.partialWithdrawal) payload.partialWithdrawal = { ...payload.partialWithdrawal, previewId: previewId ?? "PRV-NONE", amount: partialAmount(state, id) };
      const servicingRequest: Json = {
        servicingRequestId: kit.mint("SRQ"),
        depositId: id,
        requestType,
        requestedBy: holderOf(state),
        requestedAt: kit.timestamp(),
        state: "SUBMITTED",
      };
      if (Object.keys(payload).length) servicingRequest.payload = payload;
      state = putServicingRequest(state, { servicingRequestId: servicingRequest.servicingRequestId, depositId: id, requestType, state: "SUBMITTED", snapshot: servicingRequest, updatedAt: kit.timestamp() });
      return { state, message: { servicingRequest }, pathParams: { depositId: id }, correlation: { depositId: id, servicingRequestId: servicingRequest.servicingRequestId } };
    }
    case "servicing_request_read": {
      const srq = (inputs.servicingRequestId as string | undefined) ?? Object.keys(state.servicingRequests).pop();
      if (!srq) throw new EngineError("servicing_request_read cannot be drafted yet: no servicing request was made");
      return { state, message: {}, pathParams: { servicingRequestId: srq }, correlation: { servicingRequestId: srq } };
    }
    case "document_read": {
      const doc = (inputs.documentId as string | undefined) ?? latest(state, (b) => (Array.isArray(messageOf(b)?.documents) ? messageOf(b).documents[0]?.documentId : undefined));
      if (!doc) throw new EngineError("document_read cannot be drafted yet: no document is known");
      return { state, message: {}, pathParams: { documentId: doc }, correlation: {} };
    }
    case "grievance_raise": {
      const grievance: Json = example(kit, "RaiseGrievanceRequest").grievance;
      const dep = Object.values(state.deposits).pop();
      const app = Object.values(state.applications).pop();
      Object.assign(grievance, {
        grievanceId: kit.mint("GRV"),
        subjectType: dep ? "DEPOSIT" : "APPLICATION",
        subjectRef: dep?.depositId ?? app?.applicationId ?? "UNKNOWN",
        raisedBy: kit.self.subscriberId,
        raisedByParty: holderOf(state),
        raisedAgainst: state.engine.counterparty?.subscriberId ?? state.engine.bpp?.subscriberId ?? kit.fixtures.homeIssuer,
        state: "RAISED",
        raisedAt: kit.timestamp(),
      });
      delete grievance.slaDeadline;
      delete grievance.resolution;
      state = putGrievance(state, { grievanceId: grievance.grievanceId, subjectType: grievance.subjectType, subjectRef: grievance.subjectRef, state: "RAISED", snapshot: grievance, updatedAt: kit.timestamp() });
      return { state, message: { grievance }, pathParams: {}, correlation: { grievanceId: grievance.grievanceId } };
    }
    case "grievance_update":
    case "grievance_read": {
      const grv = (inputs.grievanceId as string | undefined) ?? Object.keys(state.grievances).pop();
      if (!grv) throw new EngineError(`${action} cannot be drafted yet: no grievance was raised`);
      const message: Json = action === "grievance_update" ? { state: String(inputs.grievanceState ?? "CLOSED"), note: "The resolution is accepted." } : {};
      return { state, message, pathParams: { grievanceId: grv }, correlation: { grievanceId: grv } };
    }
    default:
      throw new EngineError(`${action} is not drafted by this engine version`);
  }
}

/** A partial withdrawal: the scheme's minimum, else a tenth of the principal. */
function partialAmount(state: FdState, depositId: string): Json {
  const dep = state.deposits[depositId]?.snapshot as Json;
  const min = dep?.partialWithdrawalTerms?.minimumWithdrawal;
  if (isRecord(min)) return structuredClone(min);
  const p = dep?.principal?.amount ? toPaise(String(dep.principal.amount)) : 10_000_000n;
  return inr(p / 10n);
}

// ── the issuer's answers ──

/** The premature-withdrawal figures for a deposit as of today, by its terms (ClosurePreview). */
export function closurePreview(kit: Kit, deposit: Json, closureType: string, amount?: Json): Json {
  const principal = toPaise(String(deposit.principal.amount));
  const withdrawn = closureType === "PARTIAL_WITHDRAWAL" && amount ? toPaise(String(amount.amount)) : principal;
  const asOf = istDate(kit.now());
  const valueDate = String(deposit.valueDate);
  const terms: Json = deposit.prematureWithdrawalTerms ?? {};
  // Days held, and the band of prematureWithdrawalTerms that covers them; a month counts 30 days,
  // a year 365, for the band bounds only.
  const held = Math.max(0, Math.round((Date.parse(asOf) - Date.parse(valueDate)) / 86_400_000));
  const days = (t: Json): number => (t?.unit === "DAY" ? t.duration : t?.unit === "MONTH" ? t.duration * 30 : t?.unit === "YEAR" ? t.duration * 365 : 0);
  const band = Array.isArray(terms.bands) ? terms.bands.find((b: Json) => days(b.holdingFrom) <= held && held < days(b.holdingTo)) : undefined;
  const basisTerms: Json = band ?? terms;
  const contracted = String(deposit.rate?.value ?? "0");
  // RATE_REDUCTION: the contracted rate less the penalty; no interest at all inside noInterestBefore.
  const cut = basisTerms.penaltyBasis === "RATE_REDUCTION" ? Number(basisTerms.penaltyValue?.value ?? 0) : 0;
  const noInterest = basisTerms.rateApplicable === "NO_INTEREST" || (isRecord(terms.noInterestBefore) && held < days(terms.noInterestBefore));
  const rateApplied = noInterest ? "0.00" : Math.max(0, Number(contracted) - cut).toFixed(2);
  const basis = (deposit.compounding ?? { frequency: "QUARTERLY", dayCountConvention: "ACT_365", roundingRule: "HALF_UP_TO_PAISA" }) as CompoundingBasis;
  // Interest earned to date at a rate, by the normative computation over the withdrawn principal.
  const interestAt = (rate: string): bigint => {
    if (asOf <= valueDate || Number(rate) === 0) return 0n;
    const run = runInterest(withdrawn, rate, basis, "CUMULATIVE", valueDate, asOf);
    return run.maturity - withdrawn;
  };
  const interest = interestAt(rateApplied);
  const fee = basisTerms.penaltyBasis === "FLAT_FEE" && isRecord(basisTerms.penaltyValue) && "amount" in basisTerms.penaltyValue ? toPaise(String(basisTerms.penaltyValue.amount)) : 0n;
  // The penalty shown is the flat fee, or else the interest forgone by the reduced rate.
  const forgone = interestAt(contracted) - interest;
  const preview: Json = {
    previewId: kit.mint("PRV"),
    closureType,
    withdrawalBasis: "STANDARD",
    asOfDate: asOf,
    principal: inr(withdrawn),
    principalRemaining: inr(principal - withdrawn),
    contractedRate: { value: contracted, basis: "PER_ANNUM" },
    rateApplied: { value: rateApplied, basis: "PER_ANNUM" },
    penaltyBasis: basisTerms.penaltyBasis ?? "NONE",
    penaltyApplied: inr(fee > 0n ? fee : forgone),
    interestAlreadyPaid: inr(0n),
    interestPayable: inr(interest),
    excessInterestRecovered: inr(0n),
    charges: inr(fee),
    tdsDeducted: inr(0n),
    netPayable: inr(withdrawn + interest - fee),
    validUntil: istTimestamp(addDuration(kit.now(), "PT6H")),
  };
  if (band) preview.bandApplied = structuredClone(band);
  if (closureType === "PARTIAL_WITHDRAWAL") preview.remainder = { principal: inr(principal - withdrawn), maturityDate: deposit.maturityDate };
  return preview;
}

/** The SYNC answer to a servicing, document or grievance read, or undefined for another action. */
export function issuerServicingSync(kit: Kit, state: FdState, action: string, record: MessageRecord, reqMsg: Json): { state: FdState; message: Json; correlation: Json } | undefined {
  const params = record.pathParams ?? {};
  switch (action) {
    case "servicing_request_preview": {
      const dep = heldDeposit(state, params.depositId ?? correlationOf(record.body as Json).depositId);
      const type = String(reqMsg.requestType);
      const money = type === "PREMATURE_FULL_WITHDRAWAL" || type === "PARTIAL_WITHDRAWAL";
      const message: Json = { requestType: type, previewApplicable: money };
      if (money) message.closurePreview = closurePreview(kit, dep.snapshot, type, reqMsg.amount);
      return { state, message, correlation: { depositId: dep.depositId } };
    }
    case "servicing_request_read": {
      const held = state.servicingRequests[params.servicingRequestId as string];
      if (!held) throw new EngineError(`servicing request ${String(params.servicingRequestId)} is not held`);
      return { state, message: { servicingRequest: structuredClone(held.snapshot) }, correlation: { depositId: held.depositId, servicingRequestId: held.servicingRequestId } };
    }
    case "document_list": {
      const dep = heldDeposit(state, params.depositId);
      return { state, message: { documents: [receiptDocument(kit, dep)] }, correlation: { depositId: dep.depositId } };
    }
    case "document_read": {
      const dep = Object.values(state.deposits).find((d) => String(params.documentId).endsWith(d.depositId)) ?? heldDeposit(state, undefined);
      const doc = receiptDocument(kit, dep);
      return { state, message: { document: { ...doc, isDataInline: true, data: Buffer.from(`FD receipt ${dep.depositId}`).toString("base64") } }, correlation: { depositId: dep.depositId } };
    }
    case "deposit_events_read": {
      // Every lifecycle event the workbench pushed for the deposit, oldest first.
      const dep = heldDeposit(state, params.depositId);
      const events = state.engine.messages
        .filter((m) => m.direction === "out" && m.action === "on_lifecycle_event" && messageOf(m.body as Json)?.event?.depositId === dep.depositId)
        .map((m) => structuredClone(messageOf(m.body as Json).event));
      return { state, message: { events }, correlation: { depositId: dep.depositId } };
    }
    case "grievance_read": {
      const held = state.grievances[params.grievanceId as string];
      if (!held) throw new EngineError(`grievance ${String(params.grievanceId)} is not held`);
      return { state, message: { grievance: structuredClone(held.snapshot) }, correlation: { grievanceId: held.grievanceId } };
    }
    default:
      return undefined;
  }
}

/** The deposit's FD receipt, served by URL from the issuer's own subscriber URI for seven days. */
function receiptDocument(kit: Kit, dep: DepositRecord): Json {
  const url = `${kit.self.subscriberUri.replace(/\/$/, "")}/documents/DOC-RCPT-${dep.depositId}`;
  return {
    documentId: `DOC-RCPT-${dep.depositId}`,
    type: "FD_RECEIPT",
    format: "PDF",
    source: "ISSUER",
    name: `Receipt ${dep.depositId}`,
    isDataInline: false,
    url,
    urlExpiresAt: istTimestamp(addDuration(kit.now(), "P7D")),
    issuedAt: kit.timestamp(),
  };
}

/** The investor app to address: the request's bap, else the one the session has seen. */
function bapOf(state: FdState, reqCtx?: Json): Endpoint {
  if (reqCtx?.bap_id) return { subscriberId: reqCtx.bap_id, subscriberUri: reqCtx.bap_uri };
  const bap = state.engine.bap ?? state.engine.counterparty;
  if (!bap) throw new EngineError("the investor app's bap_id/bap_uri are not known yet: observe one of its requests first");
  return bap;
}

/** on_servicing_request, on_grievance_raise, on_grievance_update: the request's outcome. */
export function issuerServicingCallback(kit: Kit, stateIn: FdState, route: FdRoute, record: MessageRecord, req: DraftRequest): Drafted {
  let state = stateIn;
  const reqBody = record.body as Json;
  const reqCtx = contextOf(reqBody);
  const reqMsg = messageOf(reqBody);
  const inputs = req.userInputs ?? {};
  let message: Json;
  let correlation: Json;
  if (route.action === "on_servicing_request") {
    const srq: Json = structuredClone(reqMsg.servicingRequest ?? {});
    const refused = record.verdict?.accepted === false ? record.verdict.error : undefined;
    // A refused request still gets its REJECTED callback, but only for a deposit actually held.
    if (refused && !state.deposits[String(srq.depositId)]) throw new EngineError(`no on_servicing_request can be drafted: deposit ${String(srq.depositId)} is not held; the request was refused`);
    const dep = heldDeposit(state, srq.depositId ?? record.pathParams?.depositId);
    Object.assign(srq, { acknowledgedAt: kit.timestamp(), resolvedAt: kit.timestamp() });
    message = { servicingRequest: srq };
    if (refused) {
      srq.state = "REJECTED";
      srq.rejection = fdError(kit, refused);
    } else {
      srq.state = String(inputs.servicingState ?? "COMPLETED");
      srq.resolution = `${String(srq.requestType)} done`;
      const money = srq.requestType === "PREMATURE_FULL_WITHDRAWAL" || srq.requestType === "PARTIAL_WITHDRAWAL";
      if (money) {
        // Settle on the figures of the preview the request cited; recompute only if it is not found.
        const preview = latest(state, (b, m) => (m.direction === "out" && messageOf(b)?.closurePreview?.previewId === srq.payload?.[srq.requestType === "PARTIAL_WITHDRAWAL" ? "partialWithdrawal" : "prematureWithdrawal"]?.previewId ? messageOf(b).closurePreview : undefined));
        const p = preview ?? closurePreview(kit, dep.snapshot, srq.requestType, srq.payload?.partialWithdrawal?.amount);
        const snap: Json = structuredClone(dep.snapshot);
        const statement: Json = { closureType: srq.requestType, closureDate: istDate(kit.now()), netAmountCredited: structuredClone(p.netPayable), principal: structuredClone(p.principal), interestPaid: structuredClone(p.interestPayable), tdsDeducted: structuredClone(p.tdsDeducted) };
        if (srq.requestType === "PREMATURE_FULL_WITHDRAWAL") {
          snap.state = "CLOSED";
          snap.closure = statement;
        } else {
          // Deposit.originalPrincipal keeps the booked principal; principal is what remains.
          snap.originalPrincipal = structuredClone(snap.originalPrincipal ?? snap.principal);
          snap.principal = structuredClone(p.principalRemaining);
        }
        state = putDeposit(state, { ...dep, state: snap.state, snapshot: snap, updatedAt: kit.timestamp() });
        message.deposit = snap;
      }
    }
    state = putServicingRequest(state, { servicingRequestId: srq.servicingRequestId, depositId: dep.depositId, requestType: srq.requestType, state: srq.state, snapshot: srq, updatedAt: kit.timestamp() });
    correlation = { depositId: dep.depositId, servicingRequestId: srq.servicingRequestId };
  } else {
    const id = route.action === "on_grievance_raise" ? reqMsg.grievance?.grievanceId : record.pathParams?.grievanceId;
    const held = state.grievances[String(id)];
    const g: Json = structuredClone(held?.snapshot ?? reqMsg.grievance ?? {});
    if (route.action === "on_grievance_raise") {
      Object.assign(g, { state: "RESOLVED", obligedParty: "N-02 DEPOSIT_ISSUER", slaDeadline: istTimestamp(addDuration(kit.now(), "P30D")) });
      g.resolution = structuredClone(example(kit, "OnGrievanceStatusResolved").grievance?.resolution ?? { outcome: "RESOLVED", summary: "Resolved" });
    } else {
      g.state = String(reqMsg.state ?? "CLOSED");
    }
    state = putGrievance(state, { grievanceId: g.grievanceId, subjectType: g.subjectType, subjectRef: g.subjectRef, state: g.state, snapshot: g, updatedAt: kit.timestamp() });
    message = { grievance: g };
    correlation = { grievanceId: g.grievanceId };
  }
  const body: Json = {
    context: newContext(kit, route.action, { bap: bapOf(state, reqCtx), bpp: { subscriberId: reqCtx.bpp_id, subscriberUri: reqCtx.bpp_uri } }, reqCtx.transaction_id),
    fdEnvelope: newEnvelope(kit, route, "request", correlation, reqCtx.message_id),
    message,
  };
  return { state, body, pathParams: {} };
}

/** on_lifecycle_event (userInputs.eventType) and on_sla_escalation. */
export function issuerServicingWebhook(kit: Kit, stateIn: FdState, route: FdRoute, req: DraftRequest): Drafted {
  let state = stateIn;
  const inputs = req.userInputs ?? {};
  let message: Json;
  let correlation: Json;
  if (route.action === "on_sla_escalation") {
    const grv = Object.values(state.grievances).pop();
    const app = Object.values(state.applications).pop();
    // An escalation reports a breach: the SLA deadline is set an hour in the past.
    const deadline = istTimestamp(new Date(kit.now().getTime() - 3_600_000));
    message = grv
      ? { subjectRef: grv.grievanceId, subjectType: "GRIEVANCE", state: grv.state, obligedParty: "N-02 DEPOSIT_ISSUER", slaDeadline: deadline, breachedAt: kit.timestamp(), escalationLevel: 1 }
      : { subjectRef: app?.applicationId ?? "UNKNOWN", subjectType: "APPLICATION", state: app?.state ?? "UNKNOWN", obligedParty: (app?.snapshot as Json)?.obligedParty ?? "N-02 DEPOSIT_ISSUER", slaDeadline: deadline, breachedAt: kit.timestamp(), escalationLevel: 1 };
    correlation = grv ? { grievanceId: grv.grievanceId } : { applicationId: app?.applicationId };
  } else {
    const dep = heldDeposit(state, inputs.depositId);
    const snap: Json = structuredClone(dep.snapshot);
    const type = String(inputs.eventType ?? "INTEREST_PAID");
    const event: Json = { eventId: kit.mint("EVT"), depositId: dep.depositId, eventType: type, eventDate: istDate(kit.now()), emittedAt: kit.timestamp() };
    switch (type) {
      case "MATURITY_DUE": {
        const notice = structuredClone(example(kit, "OnLifecycleEventMaturityDue").event?.maturityNotice ?? {});
        if (inputs.schemeWithdrawn === true) Object.assign(notice, { schemeWithdrawn: true, fallback: "CREDIT_TO_LINKED_ACCOUNT" });
        event.maturityNotice = notice;
        event.amounts = { gross: structuredClone(snap.maturityAmount) };
        snap.state = "MATURITY_DUE";
        break;
      }
      case "RENEWED": {
        const newId = kit.mint("FD");
        // A renewal is a new deposit from the old one's maturity, on the maturity amount and the same tenure.
        const valueDate = String(snap.maturityDate ?? addDays(istDate(kit.now()), 1));
        const renewed: Json = { ...structuredClone(snap), depositId: newId, parentDepositId: dep.depositId, state: "ACTIVE", principal: structuredClone(snap.maturityAmount ?? snap.principal), valueDate, bookingDate: valueDate, maturityDate: addTenure(valueDate, snap.tenure) };
        event.renewal = { newDepositId: newId, principal: structuredClone(renewed.principal), rate: structuredClone(snap.rate), tenure: structuredClone(snap.tenure), valueDate, maturityDate: renewed.maturityDate };
        state = putDeposit(state, { depositId: newId, state: "ACTIVE", events: [], snapshot: renewed, updatedAt: kit.timestamp() });
        snap.state = "RENEWED";
        break;
      }
      case "INTEREST_PAYOUT_FAILED":
        event.payoutFailure = { reason: "ACCOUNT_CLOSED", obligedParty: "A-01 investor", resolution: "Update the payout account with a PAYOUT_ACCOUNT_CHANGE servicing request; the payout is held, not lost." };
        event.amounts = { gross: inr(toPaise("1000.00")) };
        break;
      case "PRECLOSED":
      case "PARTIALLY_WITHDRAWN": {
        // Reuse the closure statement the servicing callback already sent, so both messages agree.
        const closed = latest(state, (b, m) => (m.direction === "out" && isRecord(messageOf(b)?.deposit) && messageOf(b).deposit.depositId === dep.depositId ? messageOf(b).deposit : undefined));
        const statement = closed?.closure ?? { closureType: type === "PRECLOSED" ? "PREMATURE_FULL_WITHDRAWAL" : "PARTIAL_WITHDRAWAL", closureDate: istDate(kit.now()), netAmountCredited: structuredClone(snap.principal) };
        if (type === "PRECLOSED") event.closure = statement;
        else event.partialWithdrawal = { ...statement, closureType: "PARTIAL_WITHDRAWAL" };
        if (type === "PRECLOSED") snap.state = "PRECLOSED";
        break;
      }
      case "CLOSED":
        event.closure = { closureType: "MATURITY", closureDate: istDate(kit.now()), netAmountCredited: structuredClone(snap.maturityAmount ?? snap.principal) };
        snap.state = "CLOSED";
        break;
      default:
        event.amounts = { gross: inr(0n) };
    }
    event.state = snap.state;
    state = putDeposit(state, { ...dep, state: snap.state, snapshot: snap, updatedAt: kit.timestamp() });
    message = { event, deposit: snap };
    correlation = { depositId: dep.depositId };
  }
  const bpp = state.engine.bpp ?? kit.self;
  const body: Json = {
    context: newContext(kit, route.action, { bap: bapOf(state), bpp }, state.transactionId as string),
    fdEnvelope: newEnvelope(kit, route, "request", correlation),
    message,
  };
  return { state, body, pathParams: {} };
}

export { fromPaise };
