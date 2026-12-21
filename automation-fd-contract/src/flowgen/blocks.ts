/**
 * Blocks: reusable groups of steps. A message step names a spec action (FD 0.1.4 names, with
 * underscores) and what must come back; `inputs` and `scenario` steer the mock engine for that
 * step. A runner step is a page the tester completes, a timer, a setup or a check.
 *
 * Async requests list only the request: the compiler adds each request's `on_<action>` callback
 * from the route table.
 */
import type { Block, BlockStep, MessageStep, RunnerKind, RunnerStep } from "./types.js";

// Builders: a message step, a runner step, a block of steps.
const m = (action: string, expect: string, o: Omit<MessageStep, "action" | "expect"> = {}): MessageStep => ({ action, expect, ...o });
const r = (runner: RunnerKind, text: string, expect?: string): RunnerStep => (expect === undefined ? { runner, text } : { runner, text, expect });
const b = (title: string, ...steps: BlockStep[]): Block => ({ title, steps });

// Engine inputs for an issuer webhook that moves the application to `s`.
const state = (s: string): Record<string, unknown> => ({ state: s });
// Engine inputs for an on_refund_status that completes the refund raised by `trigger`.
const refund = (trigger: string): Record<string, unknown> => ({ refundTrigger: trigger, refundState: "COMPLETED" });

/**
 * Every block by id; skeletons chain these ids. Steps marked `raw` are wrong on purpose and must be
 * refused. For an issuer under test, the bound, nominee, payment and KYC refusal blocks get their
 * exact inputs per session from `refusalShape` in fixtures.ts, keyed on the block id.
 */
export const BLOCKS: Record<string, Block> = {
  QUOTE: b("Quote", m("quote_request", "quote on {scheme}{amt}; interestRate equals the rate card", { inputs: { schemeId: "{scheme}" } })),
  // One consent_grant carries every purpose-scoped consent the booking needs (booking.md, step 2:
  // ELIGIBILITY_CHECK and DEPOSIT_BOOKING; kyc_initiate also needs KYC). No purposes input: the
  // engine grants the consents its fixtures hold.
  CONSENT: b(
    "Consent",
    m("consent_grant", "ConsentState GRANTED for each purpose the booking needs (ELIGIBILITY_CHECK, KYC, DEPOSIT_BOOKING …), naming the issuer"),
  ),
  APP_CREATE: b("Create application", m("application_create", "ApplicationState QUOTED, version 1{mi}")),
  ELIG_NTB: b(
    "Eligibility, new to bank",
    // No on_application_state_change here: on_eligibility_check already moves the application to
    // PARTY_PENDING, and the app need not wait for a webhook before party_submit. A webhook between
    // two requests the app sends races the app in the playground's strict sequence.
    m("eligibility_check", "EligibilityOutcome NTB_CONFIRMED; ApplicationState PARTY_PENDING"),
  ),
  ELIG_ETB: b(
    "Eligibility, existing customer",
    m("eligibility_check", "EligibilityOutcome ETB_CONFIRMED, prefillAvailable true: party, KYC and nominee pre-filled for confirmation, not re-collected; the journey skips to step 8", {
      inputs: { eligibilityStatus: "ETB_CONFIRMED" },
    }),
  ),
  PARTY: b("Party details", m("party_submit", "ApplicationState KYC_PENDING")),
  // KYC_ISSUER_HOSTED, KYC_CKYC_LOOKUP, KYC_EXISTING_RELATIONSHIP: skeletons pick one by the
  // variant's KYC method (`KYC_{kyc}`). KYC_LOST and KYC_OOO are failure paths of issuer-hosted KYC.
  KYC_ISSUER_HOSTED: b(
    "KYC, issuer hosted",
    m("kyc_initiate", "hostedUrl for the issuer-hosted KYC page; redirectUrl sent", { inputs: { method: "ISSUER_HOSTED" } }),
    r("page", "Complete KYC on the issuer page; it redirects the browser back to redirectUrl with the outcome (leg a)"),
    m("on_kyc_status", "KycStatus COMPLETED, the same outcome (leg b)", { inputs: { kycStatus: "COMPLETED" } }),
    r("check", "Both legs arrived with the same outcome; whichever came second is an idempotent duplicate keyed on messageId", "dual-callback contract"),
  ),
  KYC_LOST: b(
    "KYC redirect lost",
    m("kyc_initiate", "hostedUrl for the issuer-hosted KYC page; redirectUrl sent", { inputs: { method: "ISSUER_HOSTED" } }),
    r("page", "Complete KYC, then close the browser before the redirect returns (leg a lost)"),
    m("on_kyc_status", "KycStatus COMPLETED (leg b alone)", { inputs: { kycStatus: "COMPLETED" } }),
    r("check", "The journey moves on the server leg alone", "no stranded application"),
  ),
  KYC_CKYC_LOOKUP: b(
    "KYC, CKYC lookup",
    m("kyc_initiate", "method CKYC_LOOKUP", { inputs: { method: "CKYC_LOOKUP" } }),
    m("kyc_assertion_submit", "CKYC identifier accepted; KycStatus COMPLETED (no on_kyc_status: KYC completes on the assertion)"),
  ),
  KYC_EXISTING_RELATIONSHIP: b(
    "KYC, existing relationship",
    m("kyc_initiate", "method EXISTING_RELATIONSHIP", { inputs: { method: "EXISTING_RELATIONSHIP" } }),
    m("on_kyc_status", "KycStatus COMPLETED from the existing relationship", { inputs: { kycStatus: "COMPLETED" } }),
  ),
  KYC_OOO: b(
    "KYC callbacks out of order",
    m("kyc_initiate", "hostedUrl for the issuer-hosted KYC page", { inputs: { method: "ISSUER_HOSTED" } }),
    m("on_kyc_status", "the KYC webhook arrives first: the newer application version", { inputs: { kycStatus: "COMPLETED" } }),
    m("on_kyc_initiate", "the kyc_initiate callback arrives late, with the older snapshot; your app keeps the newer version", {
      label: "late, older snapshot",
      scenario: { staleSnapshot: true },
    }),
  ),
  VKYC: b(
    "Video KYC",
    m("on_action_required", "actionType COMPLETE_VKYC", { inputs: { actionRequired: "COMPLETE_VKYC" } }),
    r("page", "Complete video KYC"),
    m("on_kyc_status", "KycStatus COMPLETED after video KYC", { inputs: { kycStatus: "COMPLETED" } }),
  ),
  ACCOUNT: b("Funding account", m("account_link", "fundingAccount linked; new application version")),
  NOMINEE: b("Nominee", m("nominee_register", "nomination (mode {nomMode}, at most {maxNominees} nominees, allocations total 100) registered")),
  NO_NOMINEE: b(
    "No-nominee declaration",
    m("nominee_register", "noNomineeDeclaration (declaredAt, capturedBy, declarationTextVersion) accepted", { inputs: { noNominee: true } }),
  ),
  CONFIRM: b("Confirm", m("application_confirm", "quoteDigest current and quote within validTill; ApplicationState FUNDING_PENDING")),
  PAY: b(
    "Pay",
    m("payment_instruct", "mode {pay}; amount equals the quoted principal{payx}", { inputs: { paymentMode: "{pay}" } }),
    r("page", "Pay by {payL}"),
    m("on_payment_status", "PaymentState REALISED; ApplicationState FUNDED", { inputs: { paymentState: "REALISED" } }),
  ),
  BOOKED: b(
    "Booked",
    m("on_deposit_booked", "depositId and receipt; booked at the quoted rate; principal equals the amount paid; ApplicationState BOOKED"),
  ),
  DISCOVERY: b("Discovery", m("discovery_schemes_query", "every declared scheme listed"), m("discovery_capability_read", "{capx}")),
  DISC_SCHEME: b(
    "Read one scheme",
    m("discovery_scheme_read", "{scheme} equals the declaration: {schx}", { inputs: { schemeId: "{scheme}" } }),
    m("discovery_ratecard_read", "{scheme}'s rate card", { inputs: { schemeId: "{scheme}" } }),
  ),
  QUOTE_EXPIRED: b(
    "Quote expires",
    r("timer", "Quote passes validTill (short test validity)", "quote expired"),
    m("application_confirm", "FD-PRODUCT-0007 QUOTE_EXPIRED; the application is retained", { scenario: { expectError: "FD-PRODUCT-0007" } }),
    m("quote_request", "new quote carrying previousQuoteId", { inputs: { requote: true } }),
  ),
  PAY_FAILED: b(
    "Payment fails",
    m("payment_instruct", "mode {pay}", { inputs: { paymentMode: "{pay}" } }),
    r("page", "The payment fails at the provider (test)"),
    m("on_payment_status", "PaymentState FAILED", { inputs: { paymentState: "FAILED" } }),
    m("payment_read", "PaymentState FAILED; no refund raised (a failed payment is not a refund trigger)"),
  ),
  DEPOSIT_FAILED: b(
    "Deposit creation fails, refund",
    r("setup", "Deposit creation fails after the funds are realised", "{forcer}"),
    m("on_application_state_change", "ApplicationState REFUND_PENDING", { inputs: state("REFUND_PENDING") }),
    m("on_refund_status", "trigger DEPOSIT_CREATION_FAILED; RefundState COMPLETED, to the source account; ApplicationState REFUNDED", { inputs: refund("DEPOSIT_CREATION_FAILED") }),
    m("payment_read", "the refund is listed against the application"),
  ),
  RESUME: b(
    "Stall and resume",
    r("timer", "Investor stops; the stall timer passes", "application stalls"),
    m("application_read", "last state retained"),
    m("application_resume", "application continues from its last state"),
  ),
  // Idempotency: the same messageId delivered again must change nothing and replay the first answer.
  DUPLICATE: b(
    "Replay one message",
    m("application_create", "ApplicationState QUOTED, version 1"),
    m("application_create", "one application; the original response replayed for every repeat (x-fd-idempotency)", {
      label: "×5, same messageId",
      scenario: { retry: true, deliveries: 5 },
    }),
  ),
  CONSENT_WD: b(
    "Withdraw consent",
    m("consent_withdraw", "ConsentState WITHDRAWN"),
    m("eligibility_check", "CONSENT error, reason CONSENT_ABSENT_OR_EXPIRED (x-fd-precondition)"),
  ),
  SIG: b(
    "Broken signature",
    m("quote_request", "ErrorResponse, class PROTOCOL: the signature does not verify", { label: "signature broken on purpose", raw: true, scenario: { badSignature: true } }),
  ),
  STALE: b(
    "Stale version",
    m("eligibility_check", "FD-PROTOCOL-0011 STALE_APPLICATION_STATE; error.reference carries the current version", {
      label: "old applicationVersion",
      scenario: { staleVersion: true, expectError: "FD-PROTOCOL-0011" },
    }),
  ),
  // Field limits: the issuer must refuse a value outside its declared limit (FIELD_REFUSED); an app
  // must keep to the mock issuer's limit (FIELD_LIMIT).
  SETUP_REACH: b("Reach the step", r("setup", "Application advanced to just before {carrier}: consent granted and every earlier journey step done", "ready to send it")),
  FIELD_REFUSED: b(
    "Field outside the limit",
    m("{carrier}", "FIELD_CONSTRAINT_VIOLATED, class PROTOCOL, retryable false, fieldPath names {field}", { label: "{field} outside {lim}", scenario: { fieldLimit: "{fc}" } }),
  ),
  FIELD_LIMIT: b(
    "Keep to a field limit",
    m("discovery_capability_read", "fieldConstraints include {field} maxLength {max}"),
    r("page", "Enter an address line longer than {max} characters"),
    r("app", "Your app asks the investor to shorten it", "no silent truncation"),
    m("party_submit", "{field} within {max} characters, as the investor re-entered it"),
  ),
  SLA_ITEM: b("One SLA commitment", r("timer", "{obligation}", "done within {window} (test value shown on screen)")),
  SETUP_DEPOSIT: b("Use a booked deposit", r("setup", "Uses {base}{holdx}", "DepositState ACTIVE")),
  DOCS: b("Documents", m("document_list", "documents for the deposit"), m("document_read", "the document")),
  GRV: b("Grievance", m("grievance_raise", "grievanceId"), m("grievance_update", "updated"), m("grievance_read", "GrievanceState RESOLVED")),
  GRV_SLA: b(
    "Grievance escalates",
    m("grievance_raise", "grievanceId"),
    r("timer", "The grievance SLA passes", "step overdue"),
    m("on_sla_escalation", "escalation delivered", { side: "ISS" }),
  ),
  GROUP_OFF: b(
    "Undeclared group",
    m("{first}", "FD-PARTICIPANT-0003, class PARTICIPANT: {group} is outside your declared actionGroups", { raw: true, scenario: { undeclaredGroup: "{group}" } }),
  ),
  // Per-scheme refusals (R28–R30): the step uses a value the scheme does not accept.
  NOMINEE_LIMIT: b(
    "Too many nominees",
    m("nominee_register", "NOMINEE_LIMIT_EXCEEDED: {scheme} accepts at most {maxNominees} nominees", { label: "{overLimit} nominees", raw: true }),
  ),
  NOMINEE_MODE: b(
    "Nomination mode refused",
    m("nominee_register", "NOMINATION_MODE_NOT_SUPPORTED: {scheme} does not accept mode {badMode}", { label: "mode {badMode}", raw: true }),
  ),
  PAY_REFUSED: b(
    "Payment mode refused",
    m("payment_instruct", "PAYMENT error: mode {bad} is not accepted on {scheme}", { inputs: { paymentMode: "{bad}" }, raw: true }),
  ),
  // The spec names no reason for a KYC method a scheme does not accept, so any typed error is the right answer.
  KYC_REFUSED: b("KYC method refused", m("kyc_initiate", "typed error: method {bad} is not accepted on {scheme}", { inputs: { method: "{bad}" }, raw: true, scenario: { expectRefusal: "ANY" } })),
  CANCEL: b(
    "Cancel, refund",
    m("application_cancel", "cancelled before valueDate; ApplicationState REFUND_PENDING"),
    m("on_refund_status", "trigger INVESTOR_CANCELLATION; RefundState COMPLETED; ApplicationState REFUNDED", { inputs: refund("INVESTOR_CANCELLATION") }),
  ),
  // The spec names no reason for a refused cancellation, so any typed error is the right answer.
  CANCEL_REFUSED: b("Cancel refused", m("application_cancel", "typed error: same-day cancellation is not permitted on {scheme}", { raw: true, scenario: { expectRefusal: "ANY" } })),
  RENEWAL: b(
    "Renew at maturity",
    r("timer", "Test clock moves to the maturity date", "deposit matures"),
    m("on_lifecycle_event", "eventType MATURITY_DUE", { inputs: { eventType: "MATURITY_DUE" } }),
    m("on_lifecycle_event", "eventType RENEWED; new depositId with parentDepositId", { inputs: { eventType: "RENEWED" } }),
    m("deposit_read", "new deposit; principal per {mo}"),
  ),
  VKYC_MISSED: b(
    "Video KYC window lapses",
    m("on_action_required", "actionType COMPLETE_VKYC", { inputs: { actionRequired: "COMPLETE_VKYC" } }),
    r("timer", "The declared vkycWindow {vkw} passes (test value)", "no video KYC done"),
    m("on_application_state_change", "ApplicationState REFUND_PENDING", { inputs: state("REFUND_PENDING") }),
    m("on_refund_status", "trigger VKYC_WINDOW_LAPSED; RefundState COMPLETED; ApplicationState REFUNDED", { inputs: refund("VKYC_WINDOW_LAPSED") }),
  ),
  CANCEL_IN_VKYC: b(
    "Cancel while video KYC is pending",
    m("on_action_required", "actionType COMPLETE_VKYC; ApplicationState VERIFICATION_PENDING", { inputs: { actionRequired: "COMPLETE_VKYC" } }),
    m("application_cancel", "cancellation accepted inside the video KYC window: the VKYC stage SKIPPED, ApplicationState REFUND_PENDING, the issuer obliged to refund"),
    m("on_refund_status", "trigger INVESTOR_CANCELLATION; RefundState COMPLETED, to the source account; ApplicationState REFUNDED", { inputs: refund("INVESTOR_CANCELLATION") }),
  ),
  // Waiver checks: CHECK_NO_VKYC ends a waived booking (R21), CHECK_VKYC_REQ one just outside it (R38).
  CHECK_NO_VKYC: b("Check: no video KYC", r("check", "eligibility_check returned vkycRequired false, and no on_action_required COMPLETE_VKYC was sent", "video KYC waived")),
  CHECK_VKYC_REQ: b("Check: video KYC required", r("check", "eligibility_check returned vkycRequired true, and the video KYC leg ran", "{miss}: the waiver does not apply")),
  SETUP_NOT_FIRST: b("Not a first deposit", r("setup", "Investor already holds a deposit from {base}", "not a first deposit")),
  CHECK_RESTRICTED: b(
    "Check: stayed within",
    r("check", "At most one nominee, in the one declared mode, and no video KYC on {scheme}", "your app stayed within the scheme"),
  ),
  // Boundary quotes (R31): the accepted step sits at the bound, the raw one just past it.
  BOUND_MIN: b(
    "Minimum amount",
    m("quote_request", "amountBounds.min: quote returned"),
    m("quote_request", "just below amountBounds.min: PRODUCT error, reason AMOUNT_OUT_OF_BOUNDS", { raw: true }),
  ),
  BOUND_MAX: b(
    "Maximum amount",
    m("quote_request", "amountBounds.max: quote returned"),
    m("quote_request", "just above amountBounds.max: PRODUCT error, reason AMOUNT_OUT_OF_BOUNDS", { raw: true }),
  ),
  BOUND_MULT: b("Amount multiple", m("quote_request", "not a multiple of amountBounds.multiples: PRODUCT error", { raw: true })),
  BOUND_TENURE: b("Tenure not offered", m("quote_request", "a tenure outside tenureOptions: PRODUCT error, reason TENURE_NOT_AVAILABLE", { raw: true })),
  ARITH: b(
    "Quote arithmetic",
    m("quote_request", "payout {pf}: effectiveYield and projectedMaturityAmount equal the spec's normative computation (Compounding) on the scheme's declared basis", { inputs: { schemeId: "{scheme}", payoutFrequency: "{pf}" } }),
  ),
  OFFER: b(
    "Offer window",
    m("quote_request", "inside the window: the offer rate from the rate card"),
    r("timer", "Test clock moves past validTo", "offer ends"),
    m("quote_request", "after the window: the standard rate"),
  ),
  NOT_YET: b(
    "Scheme not yet effective",
    m("quote_request", "before effectiveFrom: PRODUCT error, {scheme} is not effective until {from}", { raw: true }),
    r("timer", "Test clock moves past effectiveFrom", "scheme becomes effective"),
    m("quote_request", "quote returned"),
  ),
  SETUP_FRESH: b("A fresh deposit", r("setup", "A deposit on {scheme} booked today, inside the {hold} minimum holding period", "{forcer}")),
  EXPIRED: b(
    "Scheme expires",
    r("timer", "Test clock moves past effectiveTo", "scheme no longer effective"),
    m("quote_request", "PRODUCT error: {scheme} is past effectiveTo", { raw: true }),
  ),
  // Servicing (R35): preview, then the request, then the lifecycle event for its type.
  SVC_PREVIEW: b("Preview", m("servicing_request_preview", "penalty {pen}; net amount follows the scheme terms", { inputs: { requestType: "{type}" } })),
  SVC_CREATE: b("Servicing request", m("servicing_request_create", "requestType {type}", { inputs: { requestType: "{type}" } })),
  SVC_PRECLOSED: b("Preclosed", m("on_lifecycle_event", "eventType PRECLOSED; payout equals the preview", { inputs: { eventType: "PRECLOSED" } })),
  SVC_PARTIAL: b("Partly withdrawn", m("on_lifecycle_event", "eventType PARTIALLY_WITHDRAWN; payout and remaining principal equal the preview", { inputs: { eventType: "PARTIALLY_WITHDRAWN" } })),
  SVC_READ: b("Read request", m("servicing_request_read", "ServicingRequestState COMPLETED")),
  PW_HOLDING: b(
    "Inside holding period",
    m("servicing_request_create", "typed error: inside the {hold} minimum holding period", { label: "requestType PREMATURE_FULL_WITHDRAWAL", inputs: { requestType: "PREMATURE_FULL_WITHDRAWAL" }, raw: true, scenario: { expectRefusal: "WITHIN_LOCK_IN", expectError: "FD-PWB-0044" } }),
  ),
  DOC_RESUBMIT: b(
    "Document rejected, corrected",
    m("party_submit", "ApplicationState ACTION_REQUIRED, naming the unreadable document", { label: "identity document unreadable" }),
    m("on_action_required", "actionType RESUBMIT_DOCUMENT, with the obliged party and a deadline", { inputs: { actionRequired: "RESUBMIT_DOCUMENT" } }),
    m("party_submit", "corrected document accepted; ApplicationState KYC_PENDING; nothing already collected is lost", {
      label: "re-submitted with the corrected document",
      inputs: { isCorrection: true },
    }),
  ),
  // _ISS blocks send to an issuer under test; _INV blocks send to an investor app under test.
  TTL_ISS: b(
    "Expired ttl",
    m("quote_request", "ErrorResponse, class PROTOCOL: received after its ttl, rejected even though it would otherwise succeed", {
      label: "ttl already lapsed",
      raw: true,
      scenario: { expiredTtl: true },
    }),
  ),
  TTL_INV: b(
    "Expired ttl",
    m("on_application_state_change", "your app rejects it with a PROTOCOL class error and does not apply the change", {
      label: "ttl already lapsed",
      inputs: { ...state("REJECTED"), rejectionCode: "FD-PRODUCT-0007" },
      raw: true,
      scenario: { expiredTtl: true },
    }),
  ),
  DIGEST: b(
    "Quote digest mismatch",
    m("application_confirm", "FD-PRODUCT-0011 QUOTE_DIGEST_MISMATCH, class PRODUCT: the terms are not the quoted ones, so nothing is booked", {
      label: "quoteDigest of different terms",
      raw: true,
      scenario: { wrongDigest: true, expectError: "FD-PRODUCT-0011" },
    }),
  ),
  MISMATCH: b(
    "Contradicts an established value",
    m("party_submit", "FD-PROTOCOL-0012 DATA_MISMATCH_WITHIN_APPLICATION, class PROTOCOL; fieldPath /message/parties/0/dateOfBirth", {
      label: "dateOfBirth differs from the value the completed KYC covers",
      raw: true,
      scenario: { expectError: "FD-PROTOCOL-0012" },
    }),
  ),
  RESV_ISS: b(
    "Reserved value",
    m("party_submit", "ELIGIBILITY error, reason ENTITY_CLASS_NOT_SUPPORTED: rejected, not processed", {
      label: "entityClass HUF, reserved in this release",
      raw: true,
      scenario: { mutate: ['$.message.parties[0].entityClass="HUF"'], expectRefusal: "ENTITY_CLASS_NOT_SUPPORTED" },
    }),
  ),
  RESV_INV: b(
    "Reserved value",
    m("on_action_required", "your app rejects it with an ELIGIBILITY or PRODUCT class error and does not act on it", {
      label: "actionType PARTY_ACTION_PENDING, reserved in this release",
      raw: true,
      inputs: { actionRequired: [{ actionType: "PARTY_ACTION_PENDING", description: "A party action is pending (a value reserved in this release)." }] },
      scenario: { expectRefusal: ["ELIGIBILITY", "PRODUCT"] },
    }),
  ),
  CONFIRM_DUP: b(
    "Replay the confirm",
    m("application_confirm", "one confirmation; the original response replayed for every repeat; a replayed confirm must not create a second deposit (x-fd-idempotency)", {
      label: "×5, same messageId as the confirm above",
      scenario: { retry: true, deliveries: 5 },
    }),
  ),
  REDELIVER: b(
    "Redelivered webhooks",
    m("on_payment_status", "one payment recorded; the original Ack replayed", { label: "×5 concurrently, the same messageId as above", scenario: { retry: true, deliveries: 5 } }),
    m("on_deposit_booked", "one deposit, one portfolio row, one notification; the original Ack replayed", {
      label: "×5 concurrently, the same messageId as above",
      scenario: { retry: true, deliveries: 5 },
    }),
  ),
  ELIG_BLOCKED: b(
    "Eligibility blocked",
    m("eligibility_check", "EligibilityOutcome BLOCKED{brx}", { inputs: { eligibilityStatus: "BLOCKED", blockReason: "{br}" } }),
    m("on_application_state_change", "ApplicationState REJECTED{rrx}", { inputs: state("REJECTED") }),
    r("check", "No further journey call is made to this issuer for this application", "the journey ends at step 5"),
  ),
  PAYOUT_FAILED: b(
    "Interest payout fails",
    r("setup", "The payout account for {scheme}'s deposit is closed (test)", "{forcer}"),
    m("on_lifecycle_event", "eventType INTEREST_PAYOUT_FAILED, with an owner and a resolution path; the payout is not swallowed", { inputs: { eventType: "INTEREST_PAYOUT_FAILED" } }),
    m("deposit_events_read", "the failed payout is in the history"),
  ),
  SCHEME_WD: b(
    "Scheme withdrawn before maturity",
    r("setup", "{scheme} is withdrawn before the deposit matures", "{forcer}"),
    m(
      "on_lifecycle_event",
      "eventType MATURITY_DUE in advance: maturityNotice.schemeWithdrawn true, with substituteSchemeId and fallback RENEW_INTO_SUBSTITUTE, or fallback CREDIT_TO_LINKED_ACCOUNT",
      { inputs: { eventType: "MATURITY_DUE", schemeWithdrawn: true } },
    ),
    r("timer", "Test clock moves to the maturity date", "deposit matures"),
    m("on_lifecycle_event", "eventType RENEWED into the substitute scheme, or eventType CLOSED with the proceeds credited, as the notice said", { inputs: { eventType: "CLOSED" } }),
  ),
  KYC_STANDING: b(
    "KYC standing",
    m("kyc_status_read", "kycRecord HELD for the returning test investor, with validity and vkycRequired for this amount and tenure"),
    m("kyc_status_read", "kycRecord UNDETERMINED, never NOT_HELD", { label: "issuer lookup forced unavailable" }),
  ),
  KYC_UNDET_APP: b("Undetermined is not new to bank", r("app", "Your app does not treat UNDETERMINED as new to bank", "its next step is eligibility_check")),
  NO_CONSENT: b(
    "No consent",
    m("kyc_status_read", "CONSENT error, reason CONSENT_ABSENT_OR_EXPIRED: no GRANTED consent naming this issuer", { raw: true, scenario: { expectRefusal: "CONSENT_ABSENT_OR_EXPIRED" } }),
    m("eligibility_check", "CONSENT error, reason CONSENT_ABSENT_OR_EXPIRED: the PAN lookup does not run (x-fd-precondition)", { raw: true, scenario: { expectRefusal: "CONSENT_ABSENT_OR_EXPIRED" } }),
  ),
  APP_SLA: b(
    "Application overruns its window",
    r("timer", "The PARTY_PENDING window (24 hours) passes with no party_submit (test value)", "state overruns its SLA"),
    m("on_sla_escalation", "escalation for the application, naming the obliged party and the breached window", { side: "ISS" }),
  ),
  // Refund triggers after funding: each ends REFUNDED with the spec's RefundTrigger for the cause.
  PAY_OVER: b(
    "Paid amount differs, refund",
    m("payment_instruct", "mode {pay}; amount equals the quoted principal", { inputs: { paymentMode: "{pay}" } }),
    r("page", "The investor pays a different amount from the instructed one (test)"),
    m("on_payment_status", "PaymentState REALISED; the realised amount differs from the instruction", { inputs: { paymentState: "REALISED" } }),
    m("on_application_state_change", "ApplicationState REFUND_PENDING", { inputs: state("REFUND_PENDING") }),
    m("on_refund_status", "trigger AMOUNT_MISMATCH; RefundState COMPLETED, to the source account; ApplicationState REFUNDED", { inputs: refund("AMOUNT_MISMATCH") }),
  ),
  ELIG_AFTER_FUND: b(
    "Not eligible after funding, refund",
    r("setup", "After funding, the investor is found not eligible for the quoted customer category (a binding condition fails)", "{forcer}"),
    m("on_application_state_change", "ApplicationState REFUND_PENDING", { inputs: state("REFUND_PENDING") }),
    m("on_refund_status", "trigger ELIGIBILITY_REJECTED_AFTER_FUNDING; RefundState COMPLETED, to the source account; ApplicationState REFUNDED", { inputs: refund("ELIGIBILITY_REJECTED_AFTER_FUNDING") }),
  ),
  VKYC_REJECTED: b(
    "Video KYC rejected after funding, refund",
    m("on_action_required", "actionType COMPLETE_VKYC", { inputs: { actionRequired: "COMPLETE_VKYC" } }),
    r("page", "Video KYC is rejected (test)"),
    m("on_kyc_status", "KycStatus REJECTED after video KYC", { inputs: { kycStatus: "REJECTED" } }),
    m("on_application_state_change", "ApplicationState REFUND_PENDING", { inputs: state("REFUND_PENDING") }),
    m("on_refund_status", "trigger KYC_REJECTED_AFTER_FUNDING; RefundState COMPLETED, to the source account; ApplicationState REFUNDED", { inputs: refund("KYC_REJECTED_AFTER_FUNDING") }),
  ),
  SVC_REFUSED: b(
    "Servicing type refused",
    m("servicing_request_create", "FD-PARTICIPANT-0003 SERVICING_ACTION_NOT_DECLARED, class PARTICIPANT", {
      label: "requestType {type}",
      inputs: { requestType: "{type}" },
      raw: true,
      scenario: { expectError: "FD-PARTICIPANT-0003" },
    }),
  ),
  // One timed sample each; the answer_times skeleton repeats them (`{n} of {of}`).
  ANSWER_QUOTE: b("Answer time, quote", m("quote_request", "answered within the SYNC budget", { label: "sample {n} of {of}" })),
  ANSWER_READ: b("Answer time, read", m("application_read", "answered within the SYNC budget", { label: "sample {n} of {of}" })),
  READ_BACK: b("Read the application", m("application_read", "the application as the journey left it")),
};

/** A step the runner or tester performs, as opposed to a spec message. */
export const isRunnerStep = (s: BlockStep): s is RunnerStep => "runner" in s;
