/**
 * The workbench as **deposit issuer** (the investor app is under test): it judges each request
 * against its own record, the system of record, and answers as a correct issuer would — every
 * booking callback, the journey's webhooks, and the SYNC answers.
 *
 * Who changes what:
 * - `observe` decides a request (the verdict) and applies an accepted one to the application:
 *   `application_create` creates it at version 1, and every accepted state-changing request
 *   increments the version by one. A refusal changes nothing, except an expired quote, which
 *   moves the application to `QUOTE_EXPIRED` (a change, so +1).
 * - `draft` builds the answer from the record. A webhook (the issuer's own change) is drafted at
 *   the next version but only `sent` records it.
 * - `sent` records what was actually sent: quotes, deposits, payment instructions, and the
 *   application snapshot of any message that carries one (a lower version never replaces a
 *   higher one).
 */
import { createHash } from "node:crypto";
import { computeTermsDigest, signTermsDigest } from "../digest.js";
import { isRecord, jsonEqual, type JsonObject, type JsonValue } from "../json.js";
import type { FdRoute } from "../routes.js";
import {
  establishedConflicts,
  putApplication,
  putDeposit,
  putQuote,
  type ApplicationRecord,
  type Finding,
  type QuoteRecord,
} from "../state.js";
import { businessDayDeadline } from "../sla.js";
import {
  applyObligation,
  bump,
  FUNDED_STATES,
  maskAccount,
  OUTCOMES_NEEDING_BASIS,
  partyForResponse,
  PERMITTED_STATES,
  REFUND_STATE_RANK,
  refundSlaDays,
  TERMINAL_STATES,
  upsertStage,
  WITHDRAWAL_OUTCOME,
} from "./application.js";
import { refusalMatches,
  contextOf,
  correlationOf,
  echoContext,
  EngineError,
  fdError,
  findMessage,
  makeFinding,
  messageOf,
  nackBody,
  newContext,
  newEnvelope,
  patchLedger,
  WORKBENCH_CODES,
  type Kit,
} from "./kit.js";
import { fromPaise, inr, moneyEqual, toPaise } from "./money.js";
import { isPrice, priceFor } from "./pricing.js";
import type { JourneyRule } from "./rules.js";
import type { FdScenario } from "./scenario.js";
import { bodyHash, type Endpoint, type FdState, type MessageRecord, type Verdict, type VerdictError } from "./state.js";
import { addDays, addDuration, addTenure, financialYear, istDate, istTimestamp, yearsBetween } from "./time.js";
import type { DraftRequest, Inbound, Json } from "./types.js";
import { effectiveYield, runInterest, type CompoundingBasis } from "./interest.js";
import { fieldLimitProblem } from "./field-limits.js";
import { SERVICING_CALLBACKS, SERVICING_WEBHOOKS, issuerServicingCallback, issuerServicingSync, issuerServicingWebhook } from "./servicing.js";

/** The basis used when a scheme declares no `compounding`: quarterly, ACT_365, half-up to paisa. */
const DEFAULT_COMPOUNDING = { frequency: "QUARTERLY", dayCountConvention: "ACT_365", roundingRule: "HALF_UP_TO_PAISA" };

export interface RequestOutcome {
  state: FdState;
  findings: Finding[];
  verdict: Verdict;
  applicationId?: string;
}

const DIGEST_ECHOING = ["application_confirm", "payment_instruct"];

// ── observe: the verdict on an investor app's request ─────────────────────────

export function issuerObserveRequest(kit: Kit, stateIn: FdState, route: FdRoute, inbound: Inbound): RequestOutcome {
  let state = stateIn;
  const body = inbound.body;
  const ctx = contextOf(body);
  const corr = correlationOf(body);
  const msg = messageOf(body);
  const messageId: string | null = typeof ctx.message_id === "string" ? ctx.message_id : null;
  const findings: Finding[] = [];
  const caller: string = ctx.bap_id;

  const refuse = (rule: JourneyRule, code: string, message: string, extra: Omit<VerdictError, "code" | "message"> = {}, silent = false): Verdict => {
    if (!silent) {
      const f: Parameters<typeof makeFinding>[4] = { messageId, errorCode: code };
      if (extra.fieldPath !== undefined) f.fieldPath = extra.fieldPath;
      if (extra.reference !== undefined) f.reference = extra.reference;
      findings.push(makeFinding(kit, rule, route, message, f));
    }
    return { accepted: false, error: { code, message, ...extra } };
  };
  const done = (verdict: Verdict, applicationId?: string): RequestOutcome => {
    const out: RequestOutcome = { state, findings, verdict };
    if (applicationId !== undefined) out.applicationId = applicationId;
    return out;
  };

  // The context names this issuer, and an application names both parties consistently.
  if (ctx.bpp_id !== undefined && ctx.bpp_id !== kit.self.subscriberId) {
    findings.push(makeFinding(kit, "context.addressing", route, `context.bpp_id ${ctx.bpp_id} is not this issuer (${kit.self.subscriberId})`, { messageId, fieldPath: "/context/bpp_id" }));
  }
  // The correlation chain: every id the path names (v0 checks applicationId), and the application's quote.
  for (const param of route.pathParams) {
    const fromPath = inbound.pathParams?.[param];
    if (param !== "applicationId" && fromPath !== undefined && corr[param] !== undefined && corr[param] !== fromPath) {
      findings.push(makeFinding(kit, "journey.correlation", route, `correlation.${param} ${String(corr[param])} is not the path's ${fromPath}`, { messageId, fieldPath: `/fdEnvelope/correlation/${param}` }));
    }
  }
  const named = typeof corr.applicationId === "string" ? state.applications[corr.applicationId] : undefined;
  if (named && named.bapId === caller && typeof corr.quoteId === "string" && named.quoteId && corr.quoteId !== named.quoteId && route.action !== "quote_request") {
    findings.push(makeFinding(kit, "journey.correlation", route, `correlation.quoteId ${corr.quoteId} is not application ${named.applicationId}'s current quote ${named.quoteId}`, { messageId, fieldPath: "/fdEnvelope/correlation/quoteId", reference: named.quoteId }));
  }

  // The request the flow asks for (scenario.expectRequest): a field that differs is a finding, not a
  // refusal. The request may be valid protocol, but it is not the one this flow tests.
  const expectRequest = isRecord(inbound.scenario) && isRecord(inbound.scenario.expectRequest) ? inbound.scenario.expectRequest : undefined;
  for (const [field, want] of Object.entries(expectRequest ?? {})) {
    const got = field.split(".").reduce<unknown>((v, k) => (isRecord(v) ? v[k] : undefined), msg);
    if (!jsonEqual(got, want)) {
      findings.push(
        makeFinding(kit, "journey.expected-request", route, `${route.action}: ${field} is ${JSON.stringify(got)}, the flow expects ${JSON.stringify(want)}`, {
          messageId,
          fieldPath: `/message/${field.split(".").join("/")}`,
        }),
      );
    }
  }

  // A refusal the step's scenario forces (D-4) is decided here, not at the draft, so the record
  // never takes the change an acceptance would make. A version-guarded request still meets the
  // version guard first: a stale request is the participant's own defect.
  // A value outside the issuer's declared fieldConstraints is refused before anything else.
  const overLimit = fieldLimitProblem(msg, kit.fixtures.issuerDesk.fieldConstraints);
  if (overLimit) {
    const id = typeof corr.applicationId === "string" ? corr.applicationId : typeof msg.applicationId === "string" ? msg.applicationId : undefined;
    return done({ accepted: false, error: { code: WORKBENCH_CODES.FIELD_LIMIT, message: overLimit.message, fieldPath: overLimit.fieldPath } }, id);
  }

  // A request in an action group this issuer did not declare (the step plays that issuer).
  if (isRecord(inbound.scenario) && typeof inbound.scenario.undeclaredGroup === "string") {
    return done(refuse("journey.servicing", "FD-PARTICIPANT-0003", `${route.action} is in ${inbound.scenario.undeclaredGroup}, outside this issuer's declared actionGroups`, { fieldPath: "/context/action" }));
  }

  const forced = isRecord(inbound.scenario) && typeof inbound.scenario.expectError === "string" ? inbound.scenario : undefined;
  if (forced && route.versionGuard !== "application") {
    const id = typeof corr.applicationId === "string" ? corr.applicationId : typeof msg.applicationId === "string" ? msg.applicationId : undefined;
    return done({ accepted: false, error: forcedRefusal(kit, forced, id ? state.applications[id] : undefined) }, id);
  }

  switch (route.action) {
    case "quote_request":
      return done(quoteRequestVerdict(kit, state, route, msg, caller, refuse), typeof msg.applicationId === "string" ? msg.applicationId : undefined);
    case "consent_grant": {
      const consents: Json[] = Array.isArray(msg.consents) ? msg.consents : [];
      for (const [i, c] of consents.entries()) {
        if (c.grantedTo !== kit.self.subscriberId) {
          return done(refuse("journey.consent", WORKBENCH_CODES.CONSENT_REFUSED, `consent ${c.consentId} names ${c.grantedTo}, not this issuer`, { fieldPath: `/message/consents/${i}/grantedTo` }));
        }
      }
      const held = { ...state.engine.consents };
      for (const c of consents) held[c.consentId] = structuredClone(c);
      state = patchLedger(state, { consents: held });
      return done({ accepted: true });
    }
    case "application_create":
      return applicationCreate(kit, state, route, msg, corr, ctx, refuse, findings, messageId);
    case "application_read":
    case "payment_read":
    case "application_resume": {
      const id = corr.applicationId ?? inbound.pathParams?.applicationId;
      const app = id ? state.applications[id] : undefined;
      if (!app) return done(refuse("journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, `application ${String(id)} is not held`, { fieldPath: "/fdEnvelope/correlation/applicationId" }), id);
      if (app.bapId !== caller) return done(refuseOwner(kit, route, findings, messageId, "application", id, app.bapId, caller), id);
      // A resumeToken that is not the application's is refused as unknown, like an id it does not hold.
      if (route.action === "application_resume" && msg.resumeToken !== (app.snapshot as Json)?.resumeToken) {
        return done(refuse("journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, `resumeToken ${String(msg.resumeToken)} is not application ${id}'s`, { fieldPath: "/message/resumeToken" }), id);
      }
      if (route.action === "payment_read" && !(app.snapshot as Json)?.paymentInstructionId) {
        return done(refuse("journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, `application ${id} has no payment instruction yet`, { fieldPath: "/fdEnvelope/correlation/applicationId" }), id);
      }
      return done({ accepted: true }, id);
    }
    case "deposit_read":
    case "deposit_events_read":
    case "deposit_accrual_read":
    case "document_list": {
      const id = corr.depositId ?? inbound.pathParams?.depositId;
      const deposit = id ? state.deposits[id] : undefined;
      if (!deposit) return done(refuse("journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, `deposit ${String(id)} is not held`, { fieldPath: "/fdEnvelope/correlation/depositId" }));
      const owner = deposit.applicationId ? state.applications[deposit.applicationId]?.bapId : undefined;
      if (owner !== caller) return done(refuseOwner(kit, route, findings, messageId, "deposit", id, owner, caller));
      return done({ accepted: true }, deposit.applicationId);
    }
    case "quote_read": {
      const id = corr.quoteId ?? inbound.pathParams?.quoteId;
      const quote = id ? state.quotes[id] : undefined;
      if (!quote) return done(refuse("journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, `quote ${String(id)} is not held`, { fieldPath: "/fdEnvelope/correlation/quoteId" }));
      return done({ accepted: true });
    }
    case "kyc_status_read": {
      // Consent-gated exactly as eligibility_check: a GRANTED KYC or ELIGIBILITY_CHECK consent
      // naming this issuer (x-fd-precondition), and the path names this issuer.
      const id = typeof corr.applicationId === "string" ? corr.applicationId : undefined;
      const named = inbound.pathParams?.issuerSubscriberId;
      if (named !== undefined && named !== kit.self.subscriberId) {
        return done(refuse("context.addressing", WORKBENCH_CODES.OBJECT_UNKNOWN, `the path names issuer ${named}, not this issuer (${kit.self.subscriberId})`, { fieldPath: "/context/bpp_id" }), id);
      }
      const cited = typeof msg.consentId === "string" ? state.engine.consents[msg.consentId] : undefined;
      const problem = consentProblem(state, kit, msg.consentId, cited?.purpose === "ELIGIBILITY_CHECK" ? "ELIGIBILITY_CHECK" : "KYC");
      if (problem) return done(refuse("journey.consent", WORKBENCH_CODES.CONSENT_REFUSED, `${problem}; kyc_status_read needs a GRANTED KYC or ELIGIBILITY_CHECK consent naming this issuer`, { fieldPath: "/message/consentId" }), id);
      return done({ accepted: true }, id);
    }
    case "consent_withdraw": {
      // The consent is named by the path; the correlation carries the application it was granted for.
      const id = inbound.pathParams?.consentId;
      const consent = id ? state.engine.consents[id] : undefined;
      const appId = typeof corr.applicationId === "string" ? corr.applicationId : typeof consent?.applicationId === "string" ? consent.applicationId : undefined;
      if (!consent || consent.capturedBy !== caller) {
        const message = consent ? `consent ${id} was captured by ${String(consent.capturedBy)}, not ${caller}; it is refused as unknown` : `consent ${String(id)} was not granted in this transaction`;
        return done(refuse(consent ? "journey.object-owner" : "journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, message, { fieldPath: "/context/action" }), appId);
      }
      if (msg.withdrawnBy !== consent.grantedBy) {
        return done(
          refuse("journey.consent", WORKBENCH_CODES.CONSENT_REFUSED, `withdrawnBy ${JSON.stringify(msg.withdrawnBy)} is not ${String(consent.grantedBy)}, the party that granted consent ${id}: only the grantor withdraws it`, { fieldPath: "/message/withdrawnBy" }),
          appId,
        );
      }
      // Accepted: processing under the consent's purpose stops now; a later request citing it is refused.
      state = patchLedger(state, { consents: { ...state.engine.consents, [id as string]: { ...consent, state: "WITHDRAWN" } } });
      return done({ accepted: true }, appId);
    }
    default:
      break;
  }

  if (route.versionGuard === "application") return guardedRequest(kit, state, route, inbound, refuse, findings, messageId, forced);
  if (route.action === "servicing_request_create" || route.action === "servicing_request_preview") {
    // Servicing is checked against the deposit's scheme declaration before it is accepted.
    const problem = servicingProblem(kit, state, route.action, msg);
    if (problem) return done(refuse("journey.servicing", problem.code, problem.message, { fieldPath: problem.fieldPath }));
  }
  // Anything else (grievances, reads, kyc_status_read, portfolio_query): accepted as received.
  return done({ accepted: true });
}

/** Why the issuer refuses a servicing request or preview, or null. */
function servicingProblem(kit: Kit, state: FdState, action: string, msg: Json): { code: string; message: string; fieldPath: string } | null {
  const srq = action === "servicing_request_create" ? (msg.servicingRequest ?? {}) : msg;
  const type = String(srq.requestType);
  const dep = state.deposits[String(srq.depositId ?? "")] ?? (action === "servicing_request_preview" ? Object.values(state.deposits).pop() : undefined);
  const snap = (dep?.snapshot ?? {}) as Json;
  const caps = (kit.fixtures.schemes.find((s) => s.schemeId === snap.schemeId)?.capabilities ?? {}) as Json;
  const declared: string[] = Array.isArray(caps.servicingActionsSupported) ? caps.servicingActionsSupported : [];
  const ptr = action === "servicing_request_create" ? "/message/servicingRequest/requestType" : "/message/requestType";
  // No deposit held, or a request type the scheme does not declare: both are outside its declaration.
  if (!dep || !declared.includes(type)) return { code: "FD-PARTICIPANT-0003", message: `${type} is not among the scheme's servicingActionsSupported`, fieldPath: ptr };
  // The minimum holding period is the flow's test clock, not the wall clock (a deposit the mock
  // booked minutes ago): a step inside it forces the refusal (expectError FD-PWB-0044).
  if (action === "servicing_request_create" && (type === "PREMATURE_FULL_WITHDRAWAL" || type === "PARTIAL_WITHDRAWAL")) {
    const cited = srq.payload?.[type === "PARTIAL_WITHDRAWAL" ? "partialWithdrawal" : "prematureWithdrawal"]?.previewId;
    const issued = state.engine.messages.some((m) => m.direction === "out" && messageOf(m.body as Json)?.closurePreview?.previewId === cited);
    // A withdrawal must cite a preview this issuer issued, so the investor saw the penalty first.
    if (!issued) return { code: "FD-SERVICING-0001", message: `previewId ${String(cited)} is not a preview this issuer issued`, fieldPath: "/message/servicingRequest/payload" };
  }
  return null;
}

function refuseOwner(kit: Kit, route: FdRoute, findings: Finding[], messageId: string | null, what: string, id: string, owner: string | undefined, caller: string): Verdict {
  const message = `${what} ${id} belongs to ${String(owner)}, not ${caller}; it is refused as unknown, never served`;
  findings.push(makeFinding(kit, "journey.object-owner", route, message, { messageId, errorCode: WORKBENCH_CODES.OBJECT_UNKNOWN }));
  return { accepted: false, error: { code: WORKBENCH_CODES.OBJECT_UNKNOWN, message: `${what} ${id} is not held`, fieldPath: `/fdEnvelope/correlation/${what}Id` } };
}

type Refuse = (rule: JourneyRule, code: string, message: string, extra?: Omit<VerdictError, "code" | "message">, silent?: boolean) => Verdict;

function quoteRequestVerdict(kit: Kit, state: FdState, route: FdRoute, msg: Json, caller: string, refuse: Refuse): Verdict {
  const price = priceFor(kit.fixtures, msg.schemeId, msg.depositTerms, msg.customerCategory ?? "GENERAL");
  if (!isPrice(price)) {
    const code = price.fieldPath === "/message/schemeId" ? WORKBENCH_CODES.OBJECT_UNKNOWN : WORKBENCH_CODES.JOURNEY_REFUSED;
    return refuse("journey.quote-request", code, price.message, { fieldPath: price.fieldPath });
  }
  if (msg.previousQuoteId !== undefined && !state.quotes[msg.previousQuoteId]) {
    return refuse("journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, `previousQuoteId ${msg.previousQuoteId} was not issued in this transaction`, { fieldPath: "/message/previousQuoteId" });
  }
  if (msg.applicationId !== undefined) {
    const app = state.applications[msg.applicationId];
    if (!app) return refuse("journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, `application ${msg.applicationId} is not held`, { fieldPath: "/message/applicationId" });
    if (app.bapId !== caller) {
      return refuse("journey.object-owner", WORKBENCH_CODES.OBJECT_UNKNOWN, `application ${msg.applicationId} belongs to another investor app`, { fieldPath: "/message/applicationId" });
    }
    if (TERMINAL_STATES.includes(app.state) || ["FUNDED", "VERIFICATION_PENDING", "REFUND_PENDING"].includes(app.state)) {
      return refuse("journey.sequence", WORKBENCH_CODES.JOURNEY_REFUSED, `application ${app.applicationId} is ${app.state}; it cannot be re-quoted`, { fieldPath: "/message/applicationId" });
    }
  }
  void route;
  return { accepted: true };
}

function applicationCreate(
  kit: Kit,
  stateIn: FdState,
  route: FdRoute,
  msg: Json,
  corr: Json,
  ctx: Json,
  refuse: Refuse,
  findings: Finding[],
  messageId: string | null,
): RequestOutcome {
  let state = stateIn;
  const application = isRecord(msg.application) ? msg.application : {};
  const id: string | undefined = application.applicationId ?? corr.applicationId;
  const done = (verdict: Verdict): RequestOutcome => {
    const out: RequestOutcome = { state, findings, verdict };
    if (id !== undefined) out.applicationId = id;
    return out;
  };
  if (!id) return done(refuse("journey.object-unknown", WORKBENCH_CODES.JOURNEY_REFUSED, "the application carries no applicationId", { fieldPath: "/message/application/applicationId" }));
  if (state.applications[id]) {
    return done(refuse("journey.sequence", WORKBENCH_CODES.JOURNEY_REFUSED, `application ${id} already exists; a second application_create is a new message_id for the same object`, { fieldPath: "/message/application/applicationId" }));
  }
  if (application.issuerSubscriberId !== kit.self.subscriberId || application.investorAppSubscriberId !== ctx.bap_id) {
    const field = application.issuerSubscriberId !== kit.self.subscriberId ? "issuerSubscriberId" : "investorAppSubscriberId";
    return done(refuse("context.addressing", WORKBENCH_CODES.JOURNEY_REFUSED, `application.${field} ${String(application[field])} does not name the ${field === "issuerSubscriberId" ? "issuer addressed" : "sending investor app"}`, { fieldPath: `/message/application/${field}` }));
  }
  const quote = state.quotes[application.quoteId];
  if (!quote || quote.origin !== "issued") {
    return done(refuse("journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, `quote ${String(application.quoteId)} was not issued in this transaction`, { fieldPath: "/message/application/quoteId" }));
  }
  if (Date.parse(quote.validTill) < kit.now().getTime()) {
    return done(refuse("journey.quote-expired", "FD-PRODUCT-0007", `quote ${quote.quoteId} expired at ${quote.validTill}`, { reference: quote.quoteId, remedy: "Request a fresh quote; the selection is kept." }));
  }
  const terms = isRecord(application.depositTerms) ? application.depositTerms : {};
  const q = quote.quote as Json;
  const mismatch = !moneyEqual(terms.principal, q.requestedAmount)
    ? "principal"
    : !jsonEqual(terms.tenure, q.tenure)
      ? "tenure"
      : terms.payoutFrequency !== q.payoutFrequency
        ? "payoutFrequency"
        : undefined;
  if (mismatch) {
    return done(
      refuse("journey.established-field", "FD-PROTOCOL-0012", `depositTerms.${mismatch} differs from quote ${quote.quoteId}, which established it`, {
        fieldPath: `/message/application/depositTerms/${mismatch}`,
      }),
    );
  }
  // Accepted: version 1, QUOTED, the quote's terms established.
  const snapshot = applyObligation(
    kit,
    {
      applicationId: id,
      state: "QUOTED",
      version: 1,
      quoteId: quote.quoteId,
      quoteDigest: quote.termsDigest,
      schemeId: q.schemeId,
      issuerSubscriberId: kit.self.subscriberId,
      investorAppSubscriberId: ctx.bap_id,
      parties: (Array.isArray(application.parties) ? application.parties : []).map(partyForResponse),
      depositTerms: structuredClone(terms),
      resumeToken: kit.mint("RSM"),
      createdAt: application.createdAt ?? kit.timestamp(),
      expiresAt: quote.validTill,
    },
    quote.validTill,
  );
  const record: ApplicationRecord = {
    applicationId: id,
    version: 1,
    state: "QUOTED",
    established: {
      "/depositTerms/principal": structuredClone(q.requestedAmount),
      "/depositTerms/tenure": structuredClone(q.tenure),
      "/depositTerms/payoutFrequency": q.payoutFrequency,
      "/quoteId": quote.quoteId,
      "/quoteDigest": structuredClone(quote.termsDigest) as unknown as JsonValue,
    },
    quoteId: quote.quoteId,
    quoteDigest: quote.termsDigest.value,
    bapId: ctx.bap_id,
    bppId: kit.self.subscriberId,
    snapshot,
    updatedAt: kit.timestamp(),
  };
  state = putApplication(state, record);
  void messageId;
  void route;
  return done({ accepted: true });
}

function consentProblem(state: FdState, kit: Kit, consentId: unknown, purpose: string): string | null {
  const consent = typeof consentId === "string" ? state.engine.consents[consentId] : undefined;
  if (!consent) return `consent ${String(consentId)} was not granted in this transaction`;
  if (consent.purpose !== purpose) return `consent ${String(consentId)} is for ${String(consent.purpose)}, not ${purpose}`;
  if (consent.state !== "GRANTED") return `consent ${String(consentId)} is ${String(consent.state)}`;
  if (consent.grantedTo !== kit.self.subscriberId) return `consent ${String(consentId)} does not name this issuer`;
  if (typeof consent.validUntil === "string" && Date.parse(consent.validUntil) < kit.now().getTime()) return `consent ${String(consentId)} expired at ${consent.validUntil}`;
  return null;
}

function guardedRequest(kit: Kit, stateIn: FdState, route: FdRoute, inbound: Inbound, refuse: Refuse, findings: Finding[], messageId: string | null, forced?: FdScenario): RequestOutcome {
  let state = stateIn;
  const body = inbound.body;
  const ctx = contextOf(body);
  const corr = correlationOf(body);
  const msg = messageOf(body);
  const id: string | undefined = corr.applicationId ?? inbound.pathParams?.applicationId;
  const done = (verdict: Verdict): RequestOutcome => {
    const out: RequestOutcome = { state, findings, verdict };
    if (id !== undefined) out.applicationId = id;
    return out;
  };
  const app = id ? state.applications[id] : undefined;
  if (!app) return done(refuse("journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, `application ${String(id)} is not held`, { fieldPath: "/fdEnvelope/correlation/applicationId" }));
  if (app.bapId !== ctx.bap_id) return done(refuseOwner(kit, route, findings, messageId, "application", app.applicationId, app.bapId, ctx.bap_id));

  // 1. The version guard (the replay check has already run).
  const stated = corr.applicationVersion;
  if (stated !== app.version) {
    const absent = !(Number.isInteger(stated) && stated >= 1); // envelope check already reports an absent version
    return done(
      refuse(
        "journey.version-guard",
        "FD-PROTOCOL-0011",
        `${route.action} was decided against applicationVersion ${String(stated)}; the current version is ${app.version} (${app.state})`,
        {
          fieldPath: "/fdEnvelope/correlation/applicationVersion",
          reference: String(app.version),
          remedy: `Call application_read, show the investor the current state, and send a new request with applicationVersion ${app.version} and a new message_id.`,
        },
        absent,
      ),
    );
  }
  // BOOKED is terminal, except for a cancellation the scheme allows after booking (before valueDate).
  const lateCancel = route.action === "application_cancel" && cancellableAfterBooking(kit, state, app);
  if (TERMINAL_STATES.includes(app.state) && !lateCancel) {
    return done(refuse("journey.sequence", WORKBENCH_CODES.JOURNEY_REFUSED, `application ${app.applicationId} is ${app.state}, a terminal state`, { fieldPath: "/context/action" }));
  }
  const quote = app.quoteId ? state.quotes[app.quoteId] : undefined;

  // The step's scenario forces a refusal (no finding: the deviation is the workbench's own).
  // FD-PRODUCT-0007: the quote has lapsed on the issuer's clock, so the application moves to
  // QUOTE_EXPIRED (a change: +1) and the quote is no longer good for anything but a re-quote.
  if (forced) {
    const error = forcedRefusal(kit, forced, app);
    if (error.code === "FD-PRODUCT-0007" && quote) {
      const lapsed = kit.timestamp();
      state = putQuote(state, { ...quote, validTill: lapsed });
      if (app.state !== "QUOTE_EXPIRED") state = putApplication(state, bump(kit, app, {}, "QUOTE_EXPIRED", lapsed));
      error.message = `quote ${quote.quoteId} has expired and may not be ${route.action === "payment_instruct" ? "funded" : "confirmed"}`;
      error.reference = quote.quoteId;
      error.remedy = "Request a fresh quote with previousQuoteId set. The application is retained.";
    }
    return done({ accepted: false, error });
  }

  // 2. The digest, then 3. the quote's validity.
  if (DIGEST_ECHOING.includes(route.action)) {
    const echoed = isRecord(msg.quoteDigest) ? msg.quoteDigest : undefined;
    if (!quote || !echoed || echoed.value !== quote.termsDigest.value || echoed.algorithm !== quote.termsDigest.algorithm) {
      return done(
        refuse("journey.quote-digest", "FD-PRODUCT-0011", `quoteDigest is not the termsDigest of the application's current quote ${String(app.quoteId)}`, {
          fieldPath: "/message/quoteDigest",
          reference: String(app.quoteId),
          remedy: "Show the investor the current quote and confirm against its termsDigest.",
        }),
      );
    }
    if (Date.parse(quote.validTill) < kit.now().getTime()) {
      const verdict = refuse("journey.quote-expired", "FD-PRODUCT-0007", `quote ${quote.quoteId} expired at ${quote.validTill} and may not be ${route.action === "payment_instruct" ? "funded" : "confirmed"}`, {
        reference: quote.quoteId,
        remedy: "Request a fresh quote with previousQuoteId set. The application is retained.",
      });
      if (app.state !== "QUOTE_EXPIRED") state = putApplication(state, bump(kit, app, {}, "QUOTE_EXPIRED", quote.validTill));
      return done(verdict);
    }
  }

  // 4. Sequence (DP-4).
  const permitted = PERMITTED_STATES[route.action];
  if (permitted && !permitted.includes(app.state) && !lateCancel) {
    return done(refuse("journey.sequence", WORKBENCH_CODES.JOURNEY_REFUSED, `${route.action} is not permitted while the application is ${app.state}`, { fieldPath: "/context/action" }));
  }

  // 5. The action's own rules, established fields among them.
  const problem = actionRules(kit, state, route, app, quote, msg);
  if (problem) return done(refuse(problem.rule, problem.code, problem.message, problem.extra));

  // A resubmission that answers an issuer-raised ActionRequired is a correction, and says so:
  // the flag is what keeps the application from restarting (SubmitPartiesRequest.isCorrection).
  if (route.action === "party_submit") {
    const open: Json[] = app.state === "ACTION_REQUIRED" && Array.isArray((app.snapshot as Json)?.actionRequired) ? (app.snapshot as Json).actionRequired : [];
    const flagged = msg.isCorrection === true;
    if (open.length > 0 && !flagged) {
      const types = open.map((a) => String(a.actionType)).join(", ");
      findings.push(makeFinding(kit, "journey.correction", route, `party_submit answers the open ActionRequired (${types}) but says isCorrection ${JSON.stringify(msg.isCorrection ?? false)}: a correction says isCorrection: true and does not restart the application`, { messageId, fieldPath: "/message/isCorrection" }));
    } else if (open.length === 0 && flagged) {
      findings.push(makeFinding(kit, "journey.correction", route, `party_submit says isCorrection: true, but no ActionRequired is open on application ${app.applicationId} (${app.state})`, { messageId, fieldPath: "/message/isCorrection" }));
    }
  }

  state = putApplication(state, acceptRequest(kit, state, route, app, quote, msg));
  // Funds realised and no deposit yet: the cancellation raises the refund, the issuer obliged (FD-REF-02).
  if (route.action === "application_cancel" && (FUNDED_STATES.includes(app.state) || app.state === "BOOKED")) {
    let refund: Json;
    [state, refund] = raiseRefund(kit, state, app, "INVESTOR_CANCELLATION");
    const held = state.applications[app.applicationId] as ApplicationRecord;
    state = putApplication(state, { ...held, snapshot: { ...(held.snapshot as JsonObject), slaDeadline: refund.slaDeadline } });
  }
  if (route.action === "payment_instruct") {
    const pi = msg.paymentInstruction;
    const payment = {
      ...structuredClone(pi),
      state: "PENDING",
      beneficiaryAccount: structuredClone(kit.fixtures.issuerDesk.collectionAccount),
      realisationCutOff: kit.fixtures.issuerDesk.realisationCutOff,
      pendingUntil: istTimestamp(addDuration(kit.now(), kit.fixtures.issuerDesk.pendingWindow)),
    };
    state = patchLedger(state, { payments: { ...state.engine.payments, [pi.paymentInstructionId]: payment } });
  }
  if (route.action === "payment_report") {
    const held = state.engine.payments[msg.paymentInstructionId] as Json;
    const providerReference = msg.providerOutcome?.providerReference;
    if (held && providerReference) {
      state = patchLedger(state, { payments: { ...state.engine.payments, [msg.paymentInstructionId]: { ...held, providerReference } } });
    }
  }
  return done({ accepted: true });
}

interface RuleProblem {
  rule: JourneyRule;
  code: string;
  message: string;
  extra: Omit<VerdictError, "code" | "message">;
}

function established(app: ApplicationRecord, key: string): JsonValue | undefined {
  return Object.prototype.hasOwnProperty.call(app.established, key) ? app.established[key] : undefined;
}

function conflict(fieldPath: string, message: string): RuleProblem {
  return { rule: "journey.established-field", code: "FD-PROTOCOL-0012", message, extra: { fieldPath, remedy: "Re-send the established value, or omit the field." } };
}

function actionRules(kit: Kit, state: FdState, route: FdRoute, app: ApplicationRecord, quote: QuoteRecord | undefined, msg: Json): RuleProblem | null {
  const refused = (rule: JourneyRule, code: string, message: string, fieldPath: string): RuleProblem => ({ rule, code, message, extra: { fieldPath } });
  switch (route.action) {
    case "eligibility_check": {
      const problem = consentProblem(state, kit, msg.consentId, "ELIGIBILITY_CHECK");
      return problem ? refused("journey.consent", WORKBENCH_CODES.CONSENT_REFUSED, problem, "/message/consentId") : null;
    }
    case "kyc_initiate": {
      const problem = consentProblem(state, kit, msg.consentId, "KYC");
      if (problem) return refused("journey.consent", WORKBENCH_CODES.CONSENT_REFUSED, problem, "/message/consentId");
      const parties: Json[] = (app.snapshot as Json)?.parties ?? [];
      if (!parties.some((p) => p.partyId === msg.partyId)) return refused("journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, `party ${String(msg.partyId)} is not on the application`, "/message/partyId");
      // The KYC method must be one the scheme accepts (kycMethodsAccepted); none declared means any.
      const methods: string[] = (kit.fixtures.schemes.find((s) => s.schemeId === (app.snapshot as Json)?.schemeId)?.capabilities as Json)?.kycMethodsAccepted ?? [];
      if (methods.length > 0 && typeof msg.method === "string" && !methods.includes(msg.method)) {
        return refused("journey.quote-request", WORKBENCH_CODES.JOURNEY_REFUSED, `KYC method ${msg.method} is not accepted on this scheme`, "/message/method");
      }
      return null;
    }
    case "account_link": {
      const problem = consentProblem(state, kit, msg.consentId, "ACCOUNT_VERIFICATION");
      if (problem) return refused("journey.consent", WORKBENCH_CODES.CONSENT_REFUSED, problem, "/message/consentId");
      const held = established(app, "/fundingAccount");
      const reopened = ((app.snapshot as Json)?.actionRequired ?? []).some((a: Json) => a.actionType === "VERIFY_ACCOUNT");
      if (held !== undefined && !reopened && !jsonEqual(held, accountIdentity(msg.account))) {
        return conflict("/message/account", "the funding account was established when account_link verification succeeded; a different account needs an issuer-raised VERIFY_ACCOUNT");
      }
      return null;
    }
    case "party_submit": {
      const parties: Json[] = Array.isArray(msg.parties) ? msg.parties : [];
      for (const [i, party] of parties.entries()) {
        const ids = established(app, `/parties/${party.partyId}/identifiers`);
        if (Array.isArray(ids) && Array.isArray(party.identifiers)) {
          for (const [j, id] of (party.identifiers as Json[]).entries()) {
            const held = (ids as Json[]).find((h) => h.type === id.type);
            if (held && id.value !== undefined && held.value !== id.value) {
              return conflict(`/message/parties/${i}/identifiers/${j}/value`, `${party.partyId}'s ${id.type} was established when the party was first accepted; the request supplies a different one`);
            }
          }
        }
        // name and dateOfBirth change only through an issuer-raised ActionRequired naming the field;
        // the holder's role, entity class and residency never change within the application.
        const named = correctable(app, i);
        const supplied: Record<string, JsonValue> = {};
        for (const field of ["name", "dateOfBirth", "role", "entityClass", "residencyStatus"]) {
          if (party[field] !== undefined && !named.has(field)) supplied[`/parties/${party.partyId}/${field}`] = party[field];
        }
        const [first] = establishedConflicts(app, supplied);
        if (first) {
          const field = first.fieldPath.split("/").pop() as string;
          return conflict(`/message/parties/${i}/${field}`, `${party.partyId}'s ${field} is established as ${JSON.stringify(first.established)}`);
        }
      }
      return null;
    }
    case "nominee_register":
      return nominationRules(kit, app, msg);
    case "application_confirm": {
      if (msg.quoteId !== app.quoteId) return conflict("/message/quoteId", `quoteId ${String(msg.quoteId)} is not the application's quote ${String(app.quoteId)}`);
      const terms = isRecord(msg.depositTerms) ? msg.depositTerms : {};
      if (!moneyEqual(terms.principal, established(app, "/depositTerms/principal"))) return conflict("/message/depositTerms/principal", "the principal differs from the quoted one");
      if (!jsonEqual(terms.tenure, established(app, "/depositTerms/tenure"))) return conflict("/message/depositTerms/tenure", "the tenure differs from the quoted one");
      if (terms.payoutFrequency !== established(app, "/depositTerms/payoutFrequency")) return conflict("/message/depositTerms/payoutFrequency", "the payout frequency differs from the quoted one");
      return null;
    }
    case "payment_instruct": {
      const pi = isRecord(msg.paymentInstruction) ? msg.paymentInstruction : {};
      if (pi.applicationId !== undefined && pi.applicationId !== app.applicationId) {
        return refused("context.addressing", WORKBENCH_CODES.JOURNEY_REFUSED, `paymentInstruction.applicationId ${String(pi.applicationId)} is not ${app.applicationId}`, "/message/paymentInstruction/applicationId");
      }
      if (!moneyEqual(pi.amount, established(app, "/depositTerms/principal"))) {
        return conflict("/message/paymentInstruction/amount", "the amount must equal the quoted principal exactly");
      }
      const modes: string[] = (kit.fixtures.schemes.find((s) => s.schemeId === (app.snapshot as Json)?.schemeId)?.capabilities as Json)?.paymentModesAccepted ?? [];
      if (modes.length > 0 && !modes.includes(pi.mode)) return refused("journey.quote-request", WORKBENCH_CODES.JOURNEY_REFUSED, `payment mode ${String(pi.mode)} is not accepted`, "/message/paymentInstruction/mode");
      return null;
    }
    case "payment_report": {
      if (!state.engine.payments[msg.paymentInstructionId]) {
        return refused("journey.object-unknown", WORKBENCH_CODES.OBJECT_UNKNOWN, `payment instruction ${String(msg.paymentInstructionId)} is not held`, "/message/paymentInstructionId");
      }
      return null;
    }
    default:
      void quote;
      return null;
  }
}

/**
 * The party fields an open, issuer-raised `ActionRequired` names for correction: its `fieldPath`
 * points at `/message/parties/<i>/<field>` (or at the whole party) of the request payload.
 */
function correctable(app: ApplicationRecord, index: number): Set<string> {
  const out = new Set<string>();
  for (const action of ((app.snapshot as Json)?.actionRequired ?? []) as Json[]) {
    const m = typeof action?.fieldPath === "string" ? /^\/message\/parties\/(\d+)(?:\/([A-Za-z]+))?/.exec(action.fieldPath) : null;
    if (!m || Number(m[1]) !== index) continue;
    if (m[2]) out.add(m[2]);
    else ["name", "dateOfBirth"].forEach((f) => out.add(f));
  }
  return out;
}

/** The fields that identify an account, for the established-field comparison. */
function accountIdentity(account: Json): JsonValue {
  if (!isRecord(account)) return null;
  const out: JsonObject = {};
  for (const key of ["accountDataType", "accountNumber", "ifsc", "vpa"]) if (account[key] !== undefined) out[key] = account[key] as JsonValue;
  return out;
}

function nominationRules(kit: Kit, app: ApplicationRecord, msg: Json): RuleProblem | null {
  if (isRecord(msg.noNomineeDeclaration)) return null;
  const scheme = kit.fixtures.schemes.find((s) => s.schemeId === (app.snapshot as Json)?.schemeId) as Json;
  const caps = scheme?.capabilities?.nomination ?? {};
  const nominees: Json[] = Array.isArray(msg.nominees) ? msg.nominees : [];
  const p = (code: string, message: string, fieldPath: string): RuleProblem => ({ rule: "journey.nomination", code, message, extra: { fieldPath } });
  const max = Math.min(4, typeof caps.maxNominees === "number" ? caps.maxNominees : 4);
  if (nominees.length > max) return p("FD-PROTOCOL-0013", `${nominees.length} nominees; the scheme accepts at most ${max}`, `/message/nominees/${max}`);
  const mode = msg.mode ?? "SIMULTANEOUS";
  if (Array.isArray(caps.modesSupported) && !caps.modesSupported.includes(mode)) return p("FD-PROTOCOL-0016", `nomination mode ${mode} is not supported`, "/message/mode");
  if (mode === "SIMULTANEOUS") {
    let total = 0;
    for (const [i, n] of nominees.entries()) {
      const share = Number(n.nomineeAllocationPercent);
      if (!(share > 0) || Math.round(share * 100) !== share * 100) return p("FD-PROTOCOL-0014", "an allocation must be above 0 with at most two decimals", `/message/nominees/${i}/nomineeAllocationPercent`);
      total += Math.round(share * 100);
    }
    if (total !== 10000) return p("FD-PROTOCOL-0014", `the allocations total ${total / 100}, not 100`, "/message/nominees/0/nomineeAllocationPercent");
  } else {
    const seen = new Set<number>();
    for (const [i, n] of nominees.entries()) {
      if (!Number.isInteger(n.sequence) || n.sequence < 1 || n.sequence > nominees.length || seen.has(n.sequence)) return p("FD-PROTOCOL-0014", "a successive nomination numbers its nominees 1 to n", `/message/nominees/${i}/sequence`);
      seen.add(n.sequence);
    }
  }
  const method = msg.capture?.authenticationMethod;
  if (Array.isArray(caps.authenticationMethodsAccepted) && !caps.authenticationMethodsAccepted.includes(method)) {
    return p("FD-PROTOCOL-0019", `authentication method ${String(method)} is not accepted`, "/message/capture/authenticationMethod");
  }
  return null;
}

/** A `StageStatus` entry; `obligedParty` is given for the statuses that need one. */
function stageEntry(stage: string, partyId: unknown, status: string, at: string, obligedParty?: string, mode?: unknown): Json {
  const entry: Json = { stage };
  if (typeof partyId === "string") entry.partyId = partyId;
  entry.status = status;
  if (obligedParty !== undefined) entry.obligedParty = obligedParty;
  entry.mode = typeof mode === "string" ? mode : "ISSUER_HOSTED";
  entry.updatedAt = at;
  return entry;
}

/** The account a refund goes back to, as a response may carry it: the source account, masked. */
function refundAccount(source: Json): Json {
  const masked = maskAccount(source);
  const out: Json = {};
  for (const key of ["accountDataType", "maskedAccountNumber", "ifsc", "vpa", "accountHolderName", "accountType", "bankName"]) {
    if (masked[key] !== undefined) out[key] = structuredClone(masked[key]);
  }
  return out;
}

/**
 * Raises a refund on an application whose funds were realised (`Refund`): PENDING, the issuer
 * obliged, back to the payment's source account, its `slaDeadline` the trigger's SLA counted
 * from now (T+2 business days for an investor's cancellation, T+1 otherwise).
 */
function raiseRefund(kit: Kit, state: FdState, app: ApplicationRecord, trigger: string): [FdState, Json] {
  const paymentId = (app.snapshot as Json)?.paymentInstructionId;
  const payment = typeof paymentId === "string" ? (state.engine.payments[paymentId] as Json) : undefined;
  if (!payment) throw new EngineError(`application ${app.applicationId} has no payment instruction: there is nothing to refund`);
  const deadline = businessDayDeadline(kit.now(), refundSlaDays(trigger), kit.calendar) - 1;
  const refund: Json = {
    refundId: kit.mint("RFD"),
    applicationId: app.applicationId,
    paymentInstructionId: paymentId,
    trigger,
    amount: structuredClone(payment.amount),
  };
  if (isRecord(payment.sourceAccount)) refund.destinationAccount = refundAccount(payment.sourceAccount);
  refund.state = "PENDING";
  refund.obligedParty = "N-02 DEPOSIT_ISSUER";
  refund.slaDeadline = istTimestamp(new Date(deadline));
  return [patchLedger(state, { refunds: { ...(state.engine.refunds ?? {}), [refund.refundId]: refund } }), refund];
}

/** The regulatory basis the workbench, as issuer, cites for data it keeps after a withdrawal. */
const RETENTION_BASIS: Record<string, string> = {
  IDENTITY: "Prevention of Money-laundering Act 2002, s.12, and the PML (Maintenance of Records) Rules 2005: identity and KYC records are kept for five years after the relationship ends.",
  ADDRESS: "Prevention of Money-laundering Act 2002, s.12, and the PML (Maintenance of Records) Rules 2005: identity and KYC records are kept for five years after the relationship ends.",
  KYC_DOCUMENTS: "Prevention of Money-laundering Act 2002, s.12, and the PML (Maintenance of Records) Rules 2005: identity and KYC records are kept for five years after the relationship ends.",
  FINANCIAL_ACCOUNT: "Prevention of Money-laundering Act 2002, s.12: the deposit's transaction records are kept for five years after the relationship ends.",
  TAX: "Income-tax Act 1961: the deposit's interest and TDS records are kept for the assessment period.",
  DEPOSIT_HOLDINGS: "The deposit is a contract with the issuer until it matures or is closed.",
  RELATIONSHIP: "Prevention of Money-laundering Act 2002, s.12: records of the relationship are kept for five years after it ends.",
};

/**
 * What withdrawing `consent` does, per data category (on_consent_withdraw): the outcome
 * disclosed at capture where there was one; otherwise, once a deposit exists, everything but
 * contact data is retained under a cited obligation, and before that processing simply stops
 * (an abandoned application's data is purged on the declared retention schedule).
 */
function withdrawalConsequences(state: FdState, consent: Json): Json[] {
  const disclosed = new Map<string, Json>();
  for (const w of Array.isArray(consent.withdrawalConsequences) ? consent.withdrawalConsequences : []) {
    if (isRecord(w) && typeof w.dataCategory === "string") disclosed.set(w.dataCategory, w);
  }
  const booked = Object.values(state.deposits).some((d) => d.applicationId === consent.applicationId);
  const out: Json[] = [];
  for (const category of Array.isArray(consent.dataCategories) ? (consent.dataCategories as string[]) : []) {
    const said = disclosed.get(category);
    const outcome = said && WITHDRAWAL_OUTCOME[said.consequence] ? WITHDRAWAL_OUTCOME[said.consequence] : booked && category !== "CONTACT" ? "RETAINED_UNDER_OBLIGATION" : "PROCESSING_STOPPED";
    const entry: Json = { dataCategory: category, outcome };
    if (OUTCOMES_NEEDING_BASIS.includes(outcome as string)) {
      entry.regulatoryBasis = outcome === "CANNOT_BE_UNWOUND" && typeof said?.explanation === "string" ? said.explanation : (RETENTION_BASIS[category] ?? RETENTION_BASIS.RELATIONSHIP);
    }
    out.push(entry);
  }
  return out;
}

/** The record after an accepted state-changing request: one change, so version + 1. */
function acceptRequest(kit: Kit, _state: FdState, route: FdRoute, app: ApplicationRecord, quote: QuoteRecord | undefined, msg: Json): ApplicationRecord {
  const validTill = quote?.validTill;
  const snap: Json = app.snapshot ?? {};
  switch (route.action) {
    case "eligibility_check": {
      const holder = (snap.parties ?? []).find((p: Json) => p.role === "HOLDER");
      let next = bump(kit, app, { eligibility: { status: "NTB_CONFIRMED", determinedAt: kit.timestamp() } }, "PARTY_PENDING", validTill);
      if (holder) {
        next = {
          ...next,
          established: {
            ...next.established,
            [`/parties/${holder.partyId}/role`]: holder.role,
            [`/parties/${holder.partyId}/entityClass`]: holder.entityClass,
            [`/parties/${holder.partyId}/residencyStatus`]: holder.residencyStatus,
          },
        };
      }
      return next;
    }
    case "party_submit": {
      const parties: Json[] = [...(snap.parties ?? [])];
      const ids: Record<string, JsonValue> = {};
      for (const party of msg.parties ?? []) {
        const at = parties.findIndex((p) => p.partyId === party.partyId);
        if (at >= 0) parties[at] = partyForResponse(party);
        else parties.push(partyForResponse(party));
        const key = `/parties/${party.partyId}/identifiers`;
        if (Array.isArray(party.identifiers) && established(app, key) === undefined) ids[key] = structuredClone(party.identifiers);
        const index = (msg.parties as Json[]).indexOf(party);
        for (const field of correctable(app, index)) {
          const fieldKey = `/parties/${party.partyId}/${field}`;
          if (party[field] !== undefined && established(app, fieldKey) !== undefined) ids[fieldKey] = structuredClone(party[field]);
        }
      }
      const changes: Json = { parties };
      if (msg.fatcaCrsDeclaration) changes.fatcaCrsDeclaration = structuredClone(msg.fatcaCrsDeclaration);
      const nextState = ["QUOTED", "CONSENT_PENDING", "PARTY_PENDING", "ACTION_REQUIRED"].includes(app.state) ? "KYC_PENDING" : app.state;
      if (app.state === "ACTION_REQUIRED") changes.actionRequired = undefined;
      const next = bump(kit, app, changes, nextState, validTill);
      return { ...next, established: { ...next.established, ...ids } };
    }
    case "kyc_initiate": {
      const assertion = { assertionId: kit.mint("KYC"), partyId: msg.partyId, method: msg.method, status: "INITIATED" };
      return bump(kit, app, { kycAssertions: [...(snap.kycAssertions ?? []), assertion] }, app.state === "PARTY_PENDING" ? "KYC_PENDING" : app.state, validTill);
    }
    case "kyc_assertion_submit": {
      const assertion = { ...structuredClone(msg.kycAssertion), acceptedByIssuer: true, status: "COMPLETED" };
      return bump(kit, app, { kycAssertions: [...(snap.kycAssertions ?? []), assertion] }, "KYC_COMPLETE", validTill);
    }
    case "account_link": {
      const account = { ...maskAccount(msg.account), verification: { method: msg.verificationMethodRequested ?? "PENNY_DROP", verified: true, verifiedAt: kit.timestamp() } };
      const changes: Json = { fundingAccount: account };
      if (Array.isArray(snap.actionRequired)) changes.actionRequired = undefined;
      const next = bump(kit, app, changes, app.state === "ACTION_REQUIRED" ? "KYC_COMPLETE" : app.state, validTill);
      return { ...next, established: { ...next.established, "/fundingAccount": accountIdentity(msg.account) } };
    }
    case "nominee_register": {
      if (isRecord(msg.noNomineeDeclaration)) return bump(kit, app, { noNomineeDeclaration: structuredClone(msg.noNomineeDeclaration), nomination: undefined }, undefined, validTill);
      const nomination: Json = { mode: msg.mode ?? "SIMULTANEOUS", nominees: (msg.nominees ?? []).map((n: Json) => structuredClone(n)) };
      if (Array.isArray(msg.appointees)) nomination.appointees = structuredClone(msg.appointees);
      if (msg.capture) nomination.capture = structuredClone(msg.capture);
      return bump(kit, app, { nomination, noNomineeDeclaration: undefined }, undefined, validTill);
    }
    case "application_confirm":
      return bump(kit, app, {}, "FUNDING_PENDING", validTill);
    case "payment_instruct":
      return bump(kit, app, { paymentInstructionId: msg.paymentInstruction.paymentInstructionId }, undefined, validTill);
    case "payment_report":
      return bump(kit, app, {}, undefined, validTill);
    case "application_cancel": {
      // Open actions are moot once the investor cancels; an outstanding VKYC leg is skipped.
      const changes: Json = {};
      if (Array.isArray(snap.actionRequired)) changes.actionRequired = undefined;
      const vkyc = (Array.isArray(snap.stageStatus) ? snap.stageStatus : []).find((s: Json) => s?.stage === "VKYC");
      if (vkyc) changes.stageStatus = upsertStage(snap.stageStatus, stageEntry("VKYC", vkyc.partyId, "SKIPPED", kit.timestamp(), undefined, vkyc.mode));
      // After booking (sameDayCancellationAfterBooking, before valueDate) the money goes back too.
      return bump(kit, app, changes, FUNDED_STATES.includes(app.state) || app.state === "BOOKED" ? "REFUND_PENDING" : "CANCELLED", validTill);
    }
    default:
      return bump(kit, app, {}, undefined, validTill);
  }
}

// ── observe: the investor app's acknowledgement of what the workbench delivered ──

/**
 * An acknowledgement the investor app returned for a callback or webhook the workbench
 * delivered (each delivery's receipt, scenario 12). It pairs with the delivered message by the
 * echoed `message_id`. A NACK of a correct message is a finding; so is a redelivery (the same
 * bytes again) answered differently from the first delivery.
 */
export function issuerObserveReceipt(kit: Kit, state: FdState, route: FdRoute, inbound: Inbound): { findings: Finding[]; inReplyTo?: string } {
  const body = inbound.body;
  const ctx = contextOf(body);
  const id: string | undefined = typeof ctx.message_id === "string" ? ctx.message_id : undefined;
  const findings: Finding[] = [];
  const delivered = id ? findMessage(state, (m) => m.direction === "out" && m.leg === "request" && m.action === route.action && m.messageId === id) : undefined;
  if (!delivered || !id) {
    findings.push(makeFinding(kit, "app.acknowledgement", route, `the acknowledgement echoes message_id ${String(id)}, which names no ${route.action} the workbench delivered`, { messageId: id ?? null, fieldPath: "/context/message_id" }));
    return { findings };
  }
  const describe = (status: number | undefined, b: Json): string => {
    const ack = isRecord(b) && isRecord(b.message) && isRecord(b.message.ack) ? b.message.ack.status : undefined;
    const code = isRecord(b) && isRecord(b.error) ? ` ${String(b.error.code)}` : "";
    return `HTTP ${status ?? "?"} ${String(ack ?? "no ack")}${code}`;
  };
  // A webhook sent to be refused: the app must NACK it, with an error matching the expectation.
  if (delivered.expectError !== undefined) {
    const nack = body?.message?.ack?.status === "NACK";
    const e = isRecord(body.error) ? body.error : undefined;
    if (!nack) {
      findings.push(makeFinding(kit, "app.expected-refusal", route, `${route.action} ${id} was sent to be refused (${delivered.expectError}); the investor app acknowledged it`, { messageId: id, fieldPath: "/message/ack/status" }));
    } else if (!refusalMatches(delivered.expectError, e)) {
      findings.push(makeFinding(kit, "app.expected-refusal", route, `${route.action} ${id} was sent to be refused (${delivered.expectError}); the investor app refused it with ${String(e?.code)} ${String(e?.reason ?? "")}`.trim(), { messageId: id, fieldPath: "/error" }));
    }
  } else if (body?.message?.ack?.status === "NACK") {
    const e = isRecord(body.error) ? body.error : {};
    findings.push(
      makeFinding(kit, "app.acknowledgement", route, `the investor app refused ${route.action} ${id}, a correct ${route.kind}, with ${String(e.code)}: ${String(e.message ?? "")}`, {
        messageId: id,
        fieldPath: "/message/ack/status",
      }),
    );
  }
  const earlier = state.engine.messages.filter((m) => m.direction === "in" && m.leg === "response" && m.action === route.action && m.inReplyTo === id);
  const first = earlier[0];
  if (first && ((first.httpStatus ?? null) !== (inbound.httpStatus ?? null) || first.bodyHash !== bodyHash(body))) {
    findings.push(
      makeFinding(kit, "app.redelivery-ack", route, `receipt ${earlier.length + 1} of ${route.action} ${id} (the same bytes, delivered again) is ${describe(inbound.httpStatus, body)}, receipt 1 is ${describe(first.httpStatus, first.body)}: every delivery of a message is acknowledged alike`, {
        messageId: id,
      }),
    );
  }
  return { findings, inReplyTo: id };
}

// ── draft ────────────────────────────────────────────────────────────────────

interface Drafted {
  state: FdState;
  body: Json;
  pathParams: Record<string, string>;
  httpStatus?: number;
}

/** The request record an answer is for: the inbound request with the answering message's id. */
function requestRecord(state: FdState, action: string, answering: Inbound | undefined): MessageRecord {
  if (!answering) throw new EngineError(`drafting the answer to ${action} needs the request it answers (answering)`);
  const id = contextOf(answering.body).message_id;
  const record = findMessage(state, (m) => m.direction === "in" && m.leg === "request" && m.action === action && m.messageId === id);
  if (!record) throw new EngineError(`${action} ${String(id)} has not been observed in this state; observe it before drafting the answer`);
  return record;
}

/** A forced refusal (`scenario.expectError`), with the fieldPath and reference the code needs. */
export function forcedRefusal(kit: Kit, scenario: FdScenario, app: ApplicationRecord | undefined): VerdictError {
  const code = String(scenario.expectError);
  const refusal: VerdictError = { code, message: `refused as the step's scenario directs (${code})` };
  const needsField = kit.catalogue.has(code) && kit.catalogue.fieldPathReasons.includes(kit.catalogue.get(code).reason);
  if (typeof scenario.fieldPath === "string") refusal.fieldPath = scenario.fieldPath;
  else if (needsField || code.startsWith("FD-PWB-")) refusal.fieldPath = "/message";
  if (typeof scenario.reference === "string") refusal.reference = scenario.reference;
  else if (code === "FD-PROTOCOL-0011" && app) refusal.reference = String(app.version);
  else if ((code === "FD-PRODUCT-0011" || code === "FD-PRODUCT-0007") && app?.quoteId) refusal.reference = app.quoteId;
  return refusal;
}

function endsFromRequest(ctx: Json): { bap: Endpoint; bpp: Endpoint } {
  return {
    bap: { subscriberId: ctx.bap_id, subscriberUri: ctx.bap_uri },
    bpp: { subscriberId: ctx.bpp_id, subscriberUri: ctx.bpp_uri },
  };
}

function appCorrelation(app: Json, quoteId: string | undefined, depositId?: string): Json {
  const c: Json = { applicationId: app.applicationId };
  if (quoteId) c.quoteId = quoteId;
  if (depositId) c.depositId = depositId;
  c.applicationVersion = app.version;
  return c;
}

export async function issuerDraft(kit: Kit, state: FdState, route: FdRoute, req: DraftRequest): Promise<Drafted> {
  // Servicing and grievance callbacks and the deposit's lifecycle webhooks are drafted in servicing.ts.
  if (route.kind === "callback" && SERVICING_CALLBACKS.has(route.action)) return issuerServicingCallback(kit, state, route, requestRecord(state, route.inReplyTo as string, req.answering), req);
  if (route.kind === "webhook" && SERVICING_WEBHOOKS.has(route.action)) return issuerServicingWebhook(kit, state, route, req);
  if (route.kind === "callback") return issuerCallback(kit, state, route, req);
  if (route.kind === "webhook" && route.caller === "DEPOSIT_ISSUER") return issuerWebhook(kit, state, route, req);
  if (route.kind === "request" && route.mode === "SYNC" && route.callee === "DEPOSIT_ISSUER") return issuerSyncAnswer(kit, state, route, req);
  throw new EngineError(`as DEPOSIT_ISSUER the workbench does not send ${route.action} (${route.kind}, ${route.caller} → ${route.callee})`);
}

function issuerCallback(kit: Kit, stateIn: FdState, route: FdRoute, req: DraftRequest): Drafted {
  let state = stateIn;
  const requestAction = route.inReplyTo as string;
  const record = requestRecord(state, requestAction, req.answering);
  const reqBody = record.body as Json;
  const reqCtx = contextOf(reqBody);
  const reqMsg = messageOf(reqBody);
  const scenario = req.scenario ?? {};
  if (route.action === "on_consent_withdraw") return consentWithdrawCallback(kit, state, route, record, scenario);
  let app = record.applicationId ? state.applications[record.applicationId] : undefined;
  if (!app || app.bapId !== reqCtx.bap_id) {
    throw new EngineError(
      `no ${route.action} can be drafted: application ${String(record.applicationId)} is ${app ? "another investor app's" : "unknown"}, and a callback must carry the application; the request should be NACKed instead`,
    );
  }
  let refusal = record.verdict?.accepted === false ? record.verdict.error : undefined;
  if (scenario.expectError) refusal = forcedRefusal(kit, scenario, app);

  // An ETB outcome is the same change as the NTB one the record holds: the snapshot moves, the version does not.
  if (route.action === "on_eligibility_check" && !refusal && req.userInputs?.eligibilityStatus === "ETB_CONFIRMED") {
    const holder = ((app.snapshot as Json)?.parties ?? []).find((p: Json) => p.role === "HOLDER");
    const eligibility: Json = {
      status: "ETB_CONFIRMED",
      determinedAt: kit.timestamp(),
      prefillAvailable: true,
      customerCategoryConfirmed: state.quotes[app.quoteId as string]?.quote.customerCategory ?? "GENERAL",
    };
    if (holder) eligibility.prefilledParties = [partyForResponse(holder)];
    const snapshot = applyObligation(kit, { ...app.snapshot, state: "KYC_COMPLETE", eligibility }, state.quotes[app.quoteId as string]?.validTill);
    app = { ...app, state: "KYC_COMPLETE", snapshot };
    state = putApplication(state, app);
  }

  // A BLOCKED outcome: the issuer will not proceed; the blockReason (and its remedy) only where disclosed.
  if (route.action === "on_eligibility_check" && !refusal && req.userInputs?.eligibilityStatus === "BLOCKED") {
    const reason = typeof req.userInputs.blockReason === "string" && req.userInputs.blockReason ? req.userInputs.blockReason : undefined;
    const eligibility: Json = { status: "BLOCKED", determinedAt: kit.timestamp() };
    if (reason) {
      eligibility.blockReason = reason;
      eligibility.remedy = (req.userInputs.remedy as string | undefined) ?? "Visit a branch of the issuer to review your relationship";
    }
    app = { ...app, snapshot: { ...app.snapshot, eligibility } };
    state = putApplication(state, app);
  }

  // A late delivery (scenario 38): the callback carries an older snapshot than the record holds.
  const stale = scenario.staleSnapshot !== undefined && scenario.staleSnapshot !== false ? olderSnapshot(state, app, scenario.staleSnapshot) : undefined;
  const snapshot: Json = stale ?? structuredClone(app.snapshot);
  const message: Json = { application: snapshot };
  switch (route.action) {
    case "on_eligibility_check":
      message.eligibility = refusal ? { status: "ETB_CHECK_PENDING", determinedAt: kit.timestamp() } : snapshot.eligibility;
      break;
    case "on_kyc_initiate":
      if (!refusal) {
        message.hostedUrl = `${kit.self.subscriberUri.replace(/\/$/, "")}/kyc/hosted/${encodeURIComponent(app.applicationId)}`;
        message.hostedUrlExpiresAt = istTimestamp(addDuration(kit.now(), "PT30M"));
        const caps = (kit.fixtures.schemes.find((s) => s.schemeId === snapshot.schemeId)?.capabilities ?? {}) as Json;
        if (["BEFORE_FUNDING", "AFTER_FUNDING", "EITHER"].includes(caps.vkycSequencing)) {
          message.vkyc = { sequencing: caps.vkycSequencing, windowEndsAt: istTimestamp(addDuration(kit.now(), "P2D")), onBreach: "REFUND_PENDING" };
        }
      }
      break;
    case "on_payment_instruct":
    case "on_payment_report": {
      const id = route.action === "on_payment_instruct" ? reqMsg.paymentInstruction?.paymentInstructionId : reqMsg.paymentInstructionId;
      const held = id ? (state.engine.payments[id] as Json) : undefined;
      message.paymentInstruction = structuredClone(held ?? reqMsg.paymentInstruction ?? { paymentInstructionId: String(id), applicationId: app.applicationId, mode: "UPI", amount: snapshot.depositTerms?.principal, state: "FAILED" });
      if (!refusal && route.action === "on_payment_instruct" && held?.mode === "UPI") {
        const amount = held.amount?.amount ?? "0.00";
        message.upiIntent = `upi://pay?pa=${encodeURIComponent(String(kit.fixtures.issuerDesk.collectionAccount.vpa ?? "fdcollections@examplebank"))}&am=${amount}&tr=${encodeURIComponent(String(id))}&cu=INR`;
      } else if (!refusal && route.action === "on_payment_instruct" && held) {
        message.paymentUrl = `${kit.self.subscriberUri.replace(/\/$/, "")}/pay/${encodeURIComponent(String(id))}`;
      }
      break;
    }
    default:
      break;
  }
  if (refusal) message.error = fdError(kit, refusal);
  const correlation = stale ? appCorrelation(snapshot, snapshot.quoteId, snapshot.depositId) : appCorrelation(snapshot, app.quoteId, app.depositId);
  const body: Json = {
    context: newContext(kit, route.action, endsFromRequest(reqCtx), reqCtx.transaction_id),
    fdEnvelope: newEnvelope(kit, route, "request", correlation, reqCtx.message_id),
    message,
  };
  return { state, body, pathParams: {} };
}

/**
 * `on_consent_withdraw`: the consent, now WITHDRAWN, and what withdrawing it did to each data
 * category it covered. It carries no application: a consent is not part of the application
 * record, so a withdrawal never moves the application's version. A refusal states the consent
 * unchanged, no consequences, and the error.
 */
function consentWithdrawCallback(kit: Kit, state: FdState, route: FdRoute, record: MessageRecord, scenario: FdScenario): Drafted {
  const reqBody = record.body as Json;
  const reqCtx = contextOf(reqBody);
  const consentId = record.pathParams?.consentId;
  const consent = consentId ? (state.engine.consents[consentId] as Json) : undefined;
  if (!consent || consent.capturedBy !== reqCtx.bap_id) {
    throw new EngineError(`no ${route.action} can be drafted: consent ${String(consentId)} is ${consent ? "another investor app's" : "unknown"}, and the callback must carry the consent; the request should be NACKed instead`);
  }
  let refusal = record.verdict?.accepted === false ? record.verdict.error : undefined;
  if (scenario.expectError) refusal = forcedRefusal(kit, scenario, undefined);
  const message: Json = { consent: structuredClone(consent), consequences: refusal ? [] : withdrawalConsequences(state, consent) };
  if (refusal) message.error = fdError(kit, refusal);
  const correlation: Json = typeof consent.applicationId === "string" ? { applicationId: consent.applicationId } : {};
  const body: Json = {
    context: newContext(kit, route.action, endsFromRequest(reqCtx), reqCtx.transaction_id),
    fdEnvelope: newEnvelope(kit, route, "request", correlation, reqCtx.message_id),
    message,
  };
  return { state, body, pathParams: {} };
}

/**
 * An older snapshot of an application, from `engine.snapshots`: version `which`, or the highest
 * one below the current. Throws when none is held.
 */
function olderSnapshot(state: FdState, app: ApplicationRecord, which: true | number): Json {
  const held = state.engine.snapshots?.[app.applicationId] ?? {};
  const older = Object.keys(held)
    .map(Number)
    .filter((v) => Number.isInteger(v) && v < app.version)
    .sort((a, b) => a - b);
  const version = typeof which === "number" ? which : older[older.length - 1];
  if (version === undefined || version >= app.version || held[String(version)] === undefined) {
    throw new EngineError(
      `no snapshot of application ${app.applicationId} ${typeof which === "number" ? `at version ${which}` : "older than"} the current version ${app.version} is held; staleSnapshot needs one`,
    );
  }
  return structuredClone(held[String(version)]);
}

function pickApplication(state: FdState, userInputs: Record<string, unknown> | undefined): ApplicationRecord {
  const wanted = userInputs?.applicationId;
  if (typeof wanted === "string") {
    const app = state.applications[wanted];
    if (!app) throw new EngineError(`application ${wanted} is not held`);
    return app;
  }
  const apps = Object.values(state.applications).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  const last = apps[apps.length - 1];
  if (!last) throw new EngineError("no application is held in this transaction");
  return last;
}

function requireState(app: ApplicationRecord, allowed: string[], action: string, scenario: FdScenario | undefined): void {
  if (!allowed.includes(app.state) && !scenario?.outOfOrder) {
    throw new EngineError(`${action} cannot be drafted while application ${app.applicationId} is ${app.state} (expected ${allowed.join(" or ")}); set scenario.outOfOrder to force it`);
  }
}

async function issuerWebhook(kit: Kit, stateIn: FdState, route: FdRoute, req: DraftRequest): Promise<Drafted> {
  let state = stateIn;
  const app = pickApplication(state, req.userInputs);
  const quote = app.quoteId ? state.quotes[app.quoteId] : undefined;
  const validTill = quote?.validTill;
  const snap: Json = app.snapshot ?? {};
  const inputs = req.userInputs ?? {};
  const message: Json = {};
  let next: ApplicationRecord;
  switch (route.action) {
    case "on_kyc_status": {
      // ACTION_REQUIRED with COMPLETE_VKYC open: video KYC before funding (vkycSequencing BEFORE_FUNDING).
      const vkycBefore = app.state === "ACTION_REQUIRED" && (Array.isArray(snap.actionRequired) ? snap.actionRequired : []).some((a: Json) => a?.actionType === "COMPLETE_VKYC");
      if (!vkycBefore) requireState(app, ["KYC_PENDING", "FUNDED", "VERIFICATION_PENDING"], route.action, req.scenario);
      const status = (inputs.kycStatus as string | undefined) ?? "COMPLETED";
      if (!["COMPLETED", "REJECTED", "FAILED"].includes(status)) throw new EngineError(`on_kyc_status drafts COMPLETED, REJECTED or FAILED; ${status} is not supported`);
      const passed = status === "COMPLETED";
      const assertions: Json[] = structuredClone(snap.kycAssertions ?? []);
      const open = [...assertions].reverse().find((a) => a.status !== "COMPLETED");
      const holder = (snap.parties ?? []).find((p: Json) => p.role === "HOLDER");
      const isVkyc = vkycBefore || ["FUNDED", "VERIFICATION_PENDING"].includes(app.state);
      const assertion: Json = {
        assertionId: open?.assertionId ?? kit.mint("KYC"),
        partyId: open?.partyId ?? holder?.partyId ?? "PTY-1",
        method: open?.method ?? "ISSUER_HOSTED",
        performedBy: kit.self.subscriberId,
        performedAt: kit.timestamp(),
        status,
        acceptedByIssuer: passed,
        isVkyc,
      };
      if (!passed) assertion.rejectionReason = status === "REJECTED" ? "KYC_REJECTED" : "KYC_FAILED";
      const rest = assertions.filter((a) => a.assertionId !== assertion.assertionId);
      // A failed or rejected outcome leaves the state for the issuer's next move (a refund after funding).
      const after = vkycBefore ? "KYC_COMPLETE" : isVkyc ? "FUNDED" : "KYC_COMPLETE";
      next = bump(kit, app, { kycAssertions: [...rest, assertion], ...(vkycBefore && passed ? { actionRequired: undefined } : {}) }, passed ? after : app.state, validTill);
      message.kycAssertion = assertion;
      break;
    }
    case "on_payment_status": {
      requireState(app, ["FUNDING_PENDING"], route.action, req.scenario);
      const id = snap.paymentInstructionId as string | undefined;
      const held = id ? (state.engine.payments[id] as Json) : undefined;
      if (!held) throw new EngineError(`application ${app.applicationId} has no payment instruction to report on`);
      const paymentState = (inputs.paymentState as string | undefined) ?? "REALISED";
      const payment: Json = { ...structuredClone(held), state: paymentState };
      if (paymentState === "REALISED") payment.realisedAt = kit.timestamp();
      if (paymentState === "FAILED") payment.failureCode = (inputs.failureCode as string | undefined) ?? "U30";
      next = bump(kit, app, {}, paymentState === "REALISED" ? "FUNDED" : app.state, validTill);
      message.paymentInstruction = payment;
      break;
    }
    case "on_deposit_booked": {
      requireState(app, ["FUNDED"], route.action, req.scenario);
      if (!quote) throw new EngineError(`application ${app.applicationId} has no quote to book on`);
      const deposit = bookDeposit(kit, state, app, quote);
      next = bump(kit, app, { depositId: deposit.depositId }, "BOOKED", validTill);
      next = { ...next, depositId: deposit.depositId };
      message.deposit = deposit;
      message.nomineeAcknowledgement = nomineeAcknowledgement(kit, snap);
      message.receipt = receipt(kit, deposit);
      break;
    }
    case "on_application_state_change": {
      const target = inputs.state;
      if (typeof target !== "string") throw new EngineError("on_application_state_change needs userInputs.state");
      if (TERMINAL_STATES.includes(app.state) && !req.scenario?.outOfOrder) {
        throw new EngineError(`application ${app.applicationId} is ${app.state}, a terminal state; it does not change (set scenario.outOfOrder to force it)`);
      }
      const changes: Json = {};
      const holder = (snap.parties ?? []).find((p: Json) => p.role === "HOLDER");
      const vkyc = (Array.isArray(snap.stageStatus) ? snap.stageStatus : []).find((s: Json) => s?.stage === "VKYC");
      if (target === "REJECTED") {
        const code = inputs.rejectionCode;
        // Without a rejectionCode, a REJECTED after an eligibility BLOCKED derives its rejection from the block.
        const blocked = snap.eligibility?.status === "BLOCKED" ? snap.eligibility : undefined;
        if (typeof code === "string") changes.rejection = fdError(kit, { code, message: (inputs.rejectionMessage as string | undefined) ?? kit.catalogue.get(code).meaning, fieldPath: (inputs.fieldPath as string | undefined) ?? "/message" });
        else if (blocked) changes.rejection = blockedRejection(kit, blocked);
        else throw new EngineError("a REJECTED state must carry a coded reason: userInputs.rejectionCode");
      } else if (target === "VERIFICATION_PENDING") {
        // Funds realised, VKYC outstanding (vkycSequencing AFTER_FUNDING): the VKYC stage says who owes the next move.
        requireState(app, ["FUNDED"], `${route.action} to VERIFICATION_PENDING`, req.scenario);
        changes.stageStatus = upsertStage(snap.stageStatus, stageEntry("VKYC", holder?.partyId, "PENDING", kit.timestamp(), "A-01 investor"));
      } else if (target === "REFUND_PENDING") {
        // A refund trigger (RefundTrigger): the VKYC window lapsed, or funds realised and booking failed.
        requireState(app, FUNDED_STATES, `${route.action} to REFUND_PENDING`, req.scenario);
        const trigger = (inputs.refundTrigger as string | undefined) ?? (app.state === "VERIFICATION_PENDING" ? "VKYC_WINDOW_LAPSED" : "DEPOSIT_CREATION_FAILED");
        let refund: Json;
        [state, refund] = raiseRefund(kit, state, app, trigger);
        if (Array.isArray(snap.actionRequired)) changes.actionRequired = undefined;
        if (vkyc) changes.stageStatus = upsertStage(snap.stageStatus, stageEntry("VKYC", vkyc.partyId, trigger === "VKYC_WINDOW_LAPSED" ? "FAILED" : "SKIPPED", kit.timestamp(), undefined, vkyc.mode));
        next = bump(kit, app, changes, target, validTill);
        next = { ...next, snapshot: { ...(next.snapshot as JsonObject), slaDeadline: refund.slaDeadline } };
        break;
      } else if (target === "REFUNDED") {
        requireState(app, ["REFUND_PENDING"], `${route.action} to REFUNDED`, req.scenario);
      }
      next = bump(kit, app, changes, target, validTill);
      break;
    }
    case "on_action_required": {
      // After funding, the action outstanding is the video KYC leg; the application stays
      // VERIFICATION_PENDING, its VKYC stage ACTION_REQUIRED. Before funding, a stall: ACTION_REQUIRED.
      const vkycOpen = FUNDED_STATES.includes(app.state);
      const holder = (snap.parties ?? []).find((p: Json) => p.role === "HOLDER");
      const deadline = istTimestamp(addDuration(kit.now(), vkycOpen ? "PT48H" : "PT24H"));
      // Video KYC is the action after funding, or before it when the step asks for COMPLETE_VKYC.
      const vkycAction = vkycOpen || inputs.actionRequired === "COMPLETE_VKYC";
      const actions: Json[] = Array.isArray(inputs.actionRequired)
        ? structuredClone(inputs.actionRequired as Json[])
        : vkycAction
          ? [
              {
                actionType: "COMPLETE_VKYC",
                description: vkycOpen
                  ? "Complete the video KYC call on the issuer's page. The deposit is booked once it is done; if the window lapses, the money is refunded."
                  : "Complete the video KYC call on the issuer's page before you fund the deposit.",
                obligedParty: "A-01 investor",
                deadline,
                reference: kit.mint("VKYC"),
                actionUrl: `${kit.self.subscriberUri.replace(/\/$/, "")}/kyc/vkyc/${encodeURIComponent(app.applicationId)}`,
              },
            ]
          : [
              {
                actionType: "RESUBMIT_DOCUMENT",
                description: "The address proof is illegible. Please upload a clearer image of the same document.",
                obligedParty: "A-01 investor",
                deadline,
                reference: kit.mint("DOC"),
                documentType: "ADDRESS_PROOF",
                fieldPath: "/message/parties/0/address/0",
              },
            ];
      const reQuote = actions.some((a) => a.actionType === "RE_QUOTE");
      const changes: Json = { actionRequired: actions };
      if (vkycOpen) changes.stageStatus = upsertStage(snap.stageStatus, stageEntry("VKYC", holder?.partyId, "ACTION_REQUIRED", kit.timestamp(), "A-01 investor"));
      next = bump(kit, app, changes, vkycOpen ? "VERIFICATION_PENDING" : reQuote ? "QUOTE_EXPIRED" : "ACTION_REQUIRED", validTill);
      message.actionRequired = actions;
      break;
    }
    case "on_refund_status": {
      // The refund's progress (FD-REF-01): forward only, back to the source account; on completion
      // the application is REFUNDED, a terminal state.
      requireState(app, ["REFUND_PENDING"], route.action, req.scenario);
      const raised = Object.values(state.engine.refunds ?? {}).filter((r) => r.applicationId === app.applicationId);
      const held = (typeof inputs.refundId === "string" ? (state.engine.refunds ?? {})[inputs.refundId] : raised[raised.length - 1]) as Json | undefined;
      if (!held) throw new EngineError(`no refund is raised on application ${app.applicationId}: a cancellation after funding, or a REFUND_PENDING state change, raises one`);
      const from = String(held.state);
      const to = (inputs.refundState as string | undefined) ?? (from === "PENDING" ? "INITIATED" : "COMPLETED");
      const rank = REFUND_STATE_RANK[to];
      if (rank === undefined) throw new EngineError(`${to} is not a RefundState`);
      if (!req.scenario?.outOfOrder && (rank < (REFUND_STATE_RANK[from] ?? 0) || (REFUND_STATE_RANK[from] === 3 && to !== from))) {
        throw new EngineError(`refund ${String(held.refundId)} is ${from}; it cannot move to ${to}`);
      }
      const refund: Json = { ...structuredClone(held), state: to };
      if (to !== "PENDING" && refund.initiatedAt === undefined) refund.initiatedAt = kit.timestamp();
      if (to === "COMPLETED") {
        refund.completedAt = kit.timestamp();
        refund.providerReference ??= `UTR${kit.mint("X").slice(2, 14)}`;
      }
      if (to === "FAILED") refund.failureCode = (inputs.failureCode as string | undefined) ?? "ACCOUNT_CLOSED";
      next = to === "COMPLETED" ? bump(kit, app, {}, "REFUNDED", validTill) : app;
      message.refund = refund;
      break;
    }
    default:
      throw new EngineError(`${route.action} is not drafted by this engine version`);
  }
  const ledger = state.engine;
  const bap = ledger.bap ?? (ledger.counterparty as Endpoint | null);
  if (!bap) throw new EngineError("the investor app's bap_id/bap_uri are not known yet: observe one of its requests first");
  const scenario = req.scenario ?? {};
  // A late delivery (scenario 38): an older snapshot than the record holds; `sent` keeps the higher one.
  const stale = scenario.staleSnapshot !== undefined && scenario.staleSnapshot !== false ? olderSnapshot(state, app, scenario.staleSnapshot) : undefined;
  const snapshot: Json = stale ?? structuredClone(next.snapshot);
  const correlation = stale ? appCorrelation(snapshot, snapshot.quoteId, snapshot.depositId) : appCorrelation(snapshot, next.quoteId, next.depositId);
  if (isRecord(message.refund)) correlation.refundId = message.refund.refundId;
  const body: Json = {
    context: newContext(kit, route.action, { bap, bpp: ledger.bpp ?? kit.self }, state.transactionId as string),
    fdEnvelope: newEnvelope(kit, route, "request", correlation),
    message: { ...message, application: snapshot },
  };
  return { state, body, pathParams: {} };
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The deposit, booked on the quote's terms: Phase 1, the quote's figures carried unchanged. */
function bookDeposit(kit: Kit, state: FdState, app: ApplicationRecord, quote: QuoteRecord): Json {
  const q = quote.quote as Json;
  const snap: Json = app.snapshot ?? {};
  const scheme = (kit.fixtures.schemes.find((s) => s.schemeId === q.schemeId) ?? {}) as Json;
  const bookingDate = istDate(kit.now());
  const valueDate = state.engine.quoteMeta[quote.quoteId]?.valueDate ?? bookingDate;
  const depositId = kit.mint("FD");
  const deposit: Json = {
    depositId,
    issuerReferenceNumber: `${depositId.replace(/^FD-/, "FDR/")}/${bookingDate.slice(0, 4)}`,
    applicationId: app.applicationId,
    quoteId: quote.quoteId,
    quoteDigest: structuredClone(quote.termsDigest),
    schemeId: q.schemeId,
    rateCardId: q.rateCardId,
    issuerSubscriberId: kit.self.subscriberId,
    state: "BOOKED",
    principal: structuredClone(q.requestedAmount),
    rate: structuredClone(q.interestRate),
    effectiveYield: structuredClone(q.effectiveYield),
    tenure: structuredClone(q.tenure),
    compounding: structuredClone(scheme.compounding ?? DEFAULT_COMPOUNDING),
    payoutFrequency: q.payoutFrequency,
    bookingDate,
    valueDate,
    maturityDate: q.projectedMaturityDate,
    maturityAmount: structuredClone(q.projectedMaturityAmount),
    maturityInstruction: structuredClone(snap.depositTerms?.maturityInstruction ?? { instruction: "CREDIT_TO_LINKED_ACCOUNT" }),
    prematureWithdrawalTerms: structuredClone(q.prematureWithdrawalTerms),
  };
  if (q.partialWithdrawalTerms) deposit.partialWithdrawalTerms = structuredClone(q.partialWithdrawalTerms);
  deposit.payoutSchedule = structuredClone(q.interestScheduleProjection ?? []);
  if (snap.fundingAccount) {
    const { verification: _v, ...linked } = maskAccount(snap.fundingAccount);
    deposit.linkedAccount = linked;
  }
  deposit.taxProfile = {
    applicableTdsRate: structuredClone(kit.fixtures.issuerDesk.tds.applicableTdsRate),
    threshold: structuredClone(kit.fixtures.issuerDesk.tds.threshold),
    financialYear: financialYear(bookingDate),
    fytdInterestCredited: inr(0n),
    fytdTdsDeducted: inr(0n),
  };
  if (snap.nomination) deposit.nomination = structuredClone(snap.nomination);
  else if (snap.noNomineeDeclaration) deposit.noNomineeDeclaration = structuredClone(snap.noNomineeDeclaration);
  const insurance = scheme.depositInsurance ?? { covered: false };
  if (insurance.covered && insurance.coverageLimit) {
    const principal = toPaise(q.requestedAmount.amount);
    const limit = toPaise(insurance.coverageLimit.amount);
    const covered = principal < limit ? principal : limit;
    deposit.insuranceCoverage = {
      covered: true,
      scheme: insurance.scheme,
      coverageLimit: structuredClone(insurance.coverageLimit),
      coveredAmount: inr(covered),
      uncoveredAmount: inr(principal - covered),
    };
  } else {
    deposit.insuranceCoverage = { covered: false };
  }
  return deposit;
}

function nomineeAcknowledgement(kit: Kit, snap: Json): Json {
  const at = kit.timestamp();
  if (snap.noNomineeDeclaration) return { acknowledged: true, acknowledgedAt: at, nomineeRegistrationReference: kit.mint("NOM"), noNomineeDeclaration: structuredClone(snap.noNomineeDeclaration) };
  const nomination = snap.nomination;
  if (!nomination) return { acknowledged: false, acknowledgedAt: at };
  const on = typeof nomination.capture?.capturedAt === "string" ? nomination.capture.capturedAt.slice(0, 10) : istDate(kit.now());
  const mode = nomination.mode ?? "SIMULTANEOUS";
  const ack: Json = {
    acknowledged: true,
    acknowledgedAt: at,
    nomineeRegistrationReference: kit.mint("NOM"),
    mode,
    nominees: (nomination.nominees ?? []).map((n: Json) => {
      const entry: Json = { partyId: n.partyId, name: n.name };
      if (mode === "SUCCESSIVE") entry.sequence = n.sequence;
      else entry.allocationPercent = n.nomineeAllocationPercent;
      entry.isMinor = typeof n.dateOfBirth === "string" ? yearsBetween(n.dateOfBirth, on) < 18 : false;
      return entry;
    }),
  };
  if (Array.isArray(nomination.appointees) && nomination.appointees.length > 0) {
    ack.appointees = nomination.appointees.map((a: Json) => ({ partyId: a.partyId, name: a.name, actsFor: a.actsFor }));
  }
  return ack;
}

function receipt(kit: Kit, deposit: Json): Json {
  const documentId = kit.mint("DOC");
  return {
    documentId,
    type: "FD_RECEIPT",
    format: "PDF",
    source: "ISSUER",
    name: `Fixed Deposit Receipt ${deposit.depositId}`,
    isDataInline: false,
    url: `${kit.self.subscriberUri.replace(/\/$/, "")}/documents/${documentId}`,
    urlExpiresAt: istTimestamp(addDuration(kit.now(), "P7D")),
    issuedAt: kit.timestamp(),
    hash: { algorithm: "SHA-256", value: sha256(`${deposit.depositId}|${deposit.quoteDigest?.value ?? ""}`) },
  };
}

async function issuerSyncAnswer(kit: Kit, state: FdState, route: FdRoute, req: DraftRequest): Promise<Drafted> {
  const record = requestRecord(state, route.action, req.answering);
  const reqBody = record.body as Json;
  const reqCtx = contextOf(reqBody);
  const reqMsg = messageOf(reqBody);
  const scenario = req.scenario ?? {};
  const app = record.applicationId ? state.applications[record.applicationId] : undefined;
  let refusal = record.verdict?.accepted === false ? record.verdict.error : undefined;
  if (scenario.expectError) refusal = forcedRefusal(kit, scenario, app);
  const isGet = route.method === "GET";
  // A NACK to a GET carries the context its answer would: a fresh message_id (Ack.context).
  if (refusal) return { state, body: nackBody(isGet ? echoContext(kit, reqCtx, true) : reqCtx, fdError(kit, refusal)), pathParams: record.pathParams ?? {}, httpStatus: 200 };

  let message: Json;
  let correlation: Json = structuredClone(correlationOf(reqBody));
  let next = state;
  switch (route.action) {
    case "quote_request": {
      const [quote, meta] = await buildQuote(kit, reqMsg);
      message = { quote };
      correlation = { quoteId: quote.quoteId };
      if (typeof reqMsg.applicationId === "string") {
        correlation = { applicationId: reqMsg.applicationId, quoteId: quote.quoteId };
        // A re-quote replaces the application's quote: a change, so the answer states the
        // version it moves to (every issuer message about an application states it); `sent`
        // makes the change.
        const held = state.applications[reqMsg.applicationId];
        if (held && held.version >= 1) correlation.applicationVersion = held.version + 1;
      }
      next = patchLedger(next, { quoteMeta: { ...next.engine.quoteMeta, [quote.quoteId]: meta } });
      break;
    }
    case "consent_grant":
      message = { consents: structuredClone(reqMsg.consents ?? []) };
      break;
    case "application_read":
    case "application_resume": {
      const snap: Json = structuredClone(app?.snapshot);
      message = { application: snap };
      if (route.action === "application_resume") {
        message.nextAction = nextActionFor(snap.state);
        message.quoteStillValid = Date.parse(state.quotes[app?.quoteId as string]?.validTill ?? "") >= kit.now().getTime();
      }
      correlation = appCorrelation(snap, app?.quoteId, app?.depositId);
      break;
    }
    case "deposit_read": {
      const deposit = state.deposits[correlation.depositId ?? record.pathParams?.depositId];
      message = { deposit: structuredClone(deposit?.snapshot) };
      correlation = { depositId: deposit?.depositId };
      break;
    }
    case "quote_read": {
      const quote = state.quotes[correlation.quoteId ?? record.pathParams?.quoteId];
      message = { quote: structuredClone(quote?.quote) };
      correlation = { quoteId: quote?.quoteId };
      break;
    }
    case "payment_read": {
      const id = (app?.snapshot as Json)?.paymentInstructionId;
      // Every refund raised on the application, open or closed: the recovery path for a missed on_refund_status.
      const refunds = Object.values(state.engine.refunds ?? {}).filter((r) => r.applicationId === app?.applicationId);
      message = { paymentInstruction: structuredClone(state.engine.payments[id]), refunds: structuredClone(refunds) };
      correlation = { applicationId: app?.applicationId };
      break;
    }
    case "kyc_status_read": {
      const scheme = kit.fixtures.schemes.find((s) => s.schemeId === reqMsg.schemeId) as Json;
      const standing: Json = { issuerSubscriberId: kit.self.subscriberId, kycRecord: "NOT_HELD", determinedAt: kit.timestamp(), prefillAvailable: false };
      if (scheme?.capabilities?.vkycSequencing) {
        standing.vkycSequencing = scheme.capabilities.vkycSequencing;
        standing.vkycRequired = scheme.capabilities.vkycSequencing !== "NOT_REQUIRED";
      }
      message = { kycStanding: standing };
      break;
    }
    default: {
      const s = issuerServicingSync(kit, next, route.action, record, reqMsg);
      if (!s) throw new EngineError(`the SYNC answer to ${route.action} is not drafted by this engine version`);
      message = s.message;
      correlation = s.correlation;
      next = s.state;
    }
  }
  const body: Json = {
    context: echoContext(kit, reqCtx, isGet),
    fdEnvelope: newEnvelope(kit, route, "response", correlation, isGet ? undefined : reqCtx.message_id),
    message,
  };
  return { state: next, body, pathParams: record.pathParams ?? {}, httpStatus: 200 };
}

/**
 * The rejection after an eligibility BLOCKED: REJECTED "with the matching RejectionReason where a
 * blockReason was disclosed". The spec registers no code for the block reasons, so the reason's
 * registered code is used where one exists, and the workbench code FD-PWB-0041 otherwise.
 */
function blockedRejection(kit: Kit, eligibility: Json): Json {
  const reason = typeof eligibility.blockReason === "string" ? eligibility.blockReason : undefined;
  const registered = reason ? kit.catalogue.codesForReason(reason)[0] : undefined;
  const message = reason ? `the issuer will not proceed: ${reason}` : "the issuer will not proceed with this investor";
  if (registered) return fdError(kit, { code: registered, message, fieldPath: "/message/eligibility" });
  const error: Json = { code: WORKBENCH_CODES.ELIGIBILITY_BLOCKED, class: "ELIGIBILITY", message, obligedParty: "N-01 INVESTOR_APP", retryable: false, fieldPath: "/message/eligibility/status" };
  if (reason) error.reason = reason;
  if (typeof eligibility.remedy === "string") error.remedy = eligibility.remedy;
  return error;
}

/**
 * A BOOKED application the investor may still cancel: the scheme declares
 * sameDayCancellationAfterBooking.allowed, and the deposit's valueDate has not come.
 */
function cancellableAfterBooking(kit: Kit, state: FdState, app: ApplicationRecord): boolean {
  if (app.state !== "BOOKED") return false;
  const snap = app.snapshot as Json;
  const caps = (kit.fixtures.schemes.find((s) => s.schemeId === snap?.schemeId)?.capabilities ?? {}) as Json;
  if (caps.sameDayCancellationAfterBooking?.allowed !== true) return false;
  const valueDate = (app.quoteId ? state.engine.quoteMeta[app.quoteId]?.valueDate : undefined) as string | undefined;
  return valueDate === undefined || istDate(kit.now()) < valueDate;
}

function nextActionFor(state: string): string {
  const next: Record<string, string> = {
    QUOTED: "eligibility_check",
    PARTY_PENDING: "party_submit",
    KYC_PENDING: "kyc_initiate",
    KYC_COMPLETE: "application_confirm",
    FUNDING_PENDING: "payment_instruct",
    QUOTE_EXPIRED: "quote_request",
    ACTION_REQUIRED: "party_submit",
  };
  return next[state] ?? "application_read";
}

/** A signed quote for a request the verdict accepted. */
export async function buildQuote(kit: Kit, request: Json): Promise<[Json, { valueDate: string; applicationId?: string }]> {
  const category = request.customerCategory ?? "GENERAL";
  const price = priceFor(kit.fixtures, request.schemeId, request.depositTerms, category);
  if (!isPrice(price)) throw new EngineError(`cannot price the request: ${price.message}`);
  const now = kit.now();
  const terms = request.depositTerms;
  const valueDate = addDays(istDate(now), 1);
  const scheme = price.scheme as Json;
  // The spec's normative computation (Compounding), on the scheme's own basis.
  const basis = (scheme.compounding ?? DEFAULT_COMPOUNDING) as CompoundingBasis;
  const maturityDate = addTenure(valueDate, terms.tenure);
  const maturity = runInterest(toPaise(terms.principal.amount), String(price.bucket.interestRate.value), basis, terms.payoutFrequency, valueDate, maturityDate).maturity;
  const quote: Json = {
    quoteId: kit.mint("QT"),
    issuerSubscriberId: kit.self.subscriberId,
    schemeId: request.schemeId,
    rateCardId: price.rateCard.rateCardId,
    requestedAmount: structuredClone(terms.principal),
    tenure: structuredClone(terms.tenure),
    payoutFrequency: terms.payoutFrequency,
    customerCategory: category,
    interestRate: structuredClone(price.bucket.interestRate),
    // Computed, not copied from the rate card, so it always agrees with the rate and basis quoted.
    effectiveYield: { value: effectiveYield(String(price.bucket.interestRate.value), basis, terms.payoutFrequency), basis: "PER_ANNUM" },
    projectedMaturityDate: maturityDate,
    projectedMaturityAmount: { amount: fromPaise(maturity), currency: "INR", minorUnits: 2 },
    interestScheduleProjection: [],
    taxProjection: {
      applicableTdsRate: structuredClone(kit.fixtures.issuerDesk.tds.applicableTdsRate),
      threshold: structuredClone(kit.fixtures.issuerDesk.tds.threshold),
      projectedTds: inr(0n),
    },
    prematureWithdrawalTerms: structuredClone(scheme.prematureWithdrawal),
  };
  if (scheme.partialWithdrawal?.allowed === true) quote.partialWithdrawalTerms = structuredClone(scheme.partialWithdrawal);
  quote.validFrom = istTimestamp(now);
  quote.validTill = istTimestamp(addDuration(now, kit.fixtures.issuerDesk.quoteValidity));
  quote.bindingConditions = [...kit.fixtures.issuerDesk.bindingConditions];
  if (typeof request.previousQuoteId === "string") quote.previousQuoteId = request.previousQuoteId;
  quote.termsDigest = await computeTermsDigest(quote);
  quote.signature = await signTermsDigest(quote.termsDigest.value, kit.identity.signingPrivateKey as string, { signedBytes: kit.signedBytes });
  quote.signatureKeyId = `${kit.self.subscriberId}|${kit.identity.uniqueKeyId as string}|ed25519`;
  const meta: { valueDate: string; applicationId?: string } = { valueDate };
  if (typeof request.applicationId === "string") meta.applicationId = request.applicationId;
  return [quote, meta];
}

// ── sent ─────────────────────────────────────────────────────────────────────

/**
 * Where a re-quoted application resumes. The diagram's `QUOTE_EXPIRED → QUOTED` would restart
 * the journey, but a re-quote keeps the parties, consents and KYC ("the investor never
 * restarts"), so it resumes at the furthest pre-funding state its record supports. A confirmed
 * application must be confirmed again: the terms are new.
 */
export function stateAfterRequote(snapshot: Json): string {
  const kycDone = (snapshot?.kycAssertions ?? []).some((a: Json) => a.status === "COMPLETED") || snapshot?.eligibility?.status === "ETB_CONFIRMED";
  if (kycDone) return "KYC_COMPLETE";
  const partiesIn = (snapshot?.parties ?? []).some((p: Json) => Array.isArray(p.identifiers) && p.identifiers.length > 0);
  if (partiesIn) return "KYC_PENDING";
  if (snapshot?.eligibility) return "PARTY_PENDING";
  return "QUOTED";
}

/** Records the business state a message the workbench sent as issuer implies. */
export function issuerSent(kit: Kit, stateIn: FdState, route: FdRoute, body: Json, request: MessageRecord | undefined): FdState {
  let state = stateIn;
  const msg = messageOf(body);
  if (isRecord(body) && isRecord(body.message) && "ack" in body.message) return state; // a NACK changes nothing

  if (route.action === "quote_request" && isRecord(msg.quote)) {
    const quote = msg.quote as JsonObject;
    const record: QuoteRecord = {
      quoteId: String(quote.quoteId),
      origin: "issued",
      quote,
      termsDigest: quote.termsDigest as unknown as { algorithm: string; value: string },
      validFrom: String(quote.validFrom),
      validTill: String(quote.validTill),
      issuerSubscriberId: kit.self.subscriberId,
      recordedAt: kit.timestamp(),
    };
    if (typeof quote.previousQuoteId === "string") record.previousQuoteId = quote.previousQuoteId;
    const requested = request ? messageOf(request.body).applicationId : undefined;
    if (typeof requested === "string") record.applicationId = requested;
    const messageId = contextOf(body).message_id;
    if (typeof messageId === "string") record.messageId = messageId;
    state = putQuote(state, record);
    if (!state.engine.quoteMeta[record.quoteId]) {
      state = patchLedger(state, { quoteMeta: { ...state.engine.quoteMeta, [record.quoteId]: { valueDate: addDays(String(quote.validFrom).slice(0, 10), 1) } } });
    }
    // A re-quote within an application replaces its quote: a change, so the version moves.
    const app = typeof requested === "string" ? state.applications[requested] : undefined;
    if (app && app.quoteId !== record.quoteId) {
      const q = quote as Json;
      const next = bump(kit, app, { quoteId: record.quoteId, quoteDigest: record.termsDigest, expiresAt: record.validTill, actionRequired: undefined }, stateAfterRequote(app.snapshot as Json), record.validTill);
      state = putApplication(state, {
        ...next,
        quoteId: record.quoteId,
        quoteDigest: record.termsDigest.value,
        established: {
          ...next.established,
          "/quoteId": record.quoteId,
          "/quoteDigest": structuredClone(record.termsDigest) as unknown as JsonValue,
          "/depositTerms/principal": structuredClone(q.requestedAmount),
          "/depositTerms/tenure": structuredClone(q.tenure),
          "/depositTerms/payoutFrequency": q.payoutFrequency,
        },
      });
    }
    return state;
  }

  const application = isRecord(msg.application) ? (msg.application as Json) : undefined;
  if (application && typeof application.applicationId === "string") {
    const held = state.applications[application.applicationId];
    if (held && Number.isInteger(application.version) && application.version >= held.version) {
      const next: ApplicationRecord = { ...held, version: application.version, state: application.state, snapshot: structuredClone(application), updatedAt: kit.timestamp() };
      if (typeof application.depositId === "string") next.depositId = application.depositId;
      state = putApplication(state, next);
    }
  }
  if (isRecord(msg.paymentInstruction) && typeof msg.paymentInstruction.paymentInstructionId === "string") {
    state = patchLedger(state, { payments: { ...state.engine.payments, [msg.paymentInstruction.paymentInstructionId]: structuredClone(msg.paymentInstruction) as JsonObject } });
  }
  if (route.action === "on_kyc_status" && msg.kycAssertion?.status === "COMPLETED" && application) {
    const held = state.applications[application.applicationId];
    const party = (application.parties ?? []).find((p: Json) => p.partyId === msg.kycAssertion.partyId);
    if (held && party) {
      const fields: Record<string, JsonValue> = {};
      for (const f of ["name", "dateOfBirth"]) {
        const key = `/parties/${party.partyId}/${f}`;
        if (party[f] !== undefined && held.established[key] === undefined) fields[key] = party[f];
      }
      state = putApplication(state, { ...held, established: { ...held.established, ...fields } });
    }
  }
  if (isRecord(msg.refund) && typeof msg.refund.refundId === "string") {
    state = patchLedger(state, { refunds: { ...(state.engine.refunds ?? {}), [msg.refund.refundId]: structuredClone(msg.refund) as JsonObject } });
  }
  if (route.action === "on_deposit_booked" && isRecord(msg.deposit)) {
    const deposit = msg.deposit as Json;
    if (!state.deposits[deposit.depositId]) {
      state = putDeposit(state, {
        depositId: deposit.depositId,
        applicationId: deposit.applicationId,
        state: deposit.state,
        quoteId: deposit.quoteId,
        quoteDigest: deposit.quoteDigest?.value,
        events: [],
        snapshot: structuredClone(deposit),
        updatedAt: kit.timestamp(),
      });
    }
  }
  return state;
}
