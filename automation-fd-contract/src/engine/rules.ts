/**
 * The journey rules `observe` applies on top of v0's envelope checks. Each finding names one of
 * these rules. Its requirement IDs are the route's own (`x-fd-requirements`; a callback inherits
 * its request's), plus the design principle a rule enforces where it enforces one: DP-4
 * (journeys are normative), DP-8 (errors are coded) and DP-13 (idempotent by construction).
 */
export const JOURNEY_RULES = {
  // ── every role ─────────────────────────────────────────────────────────────
  "route.unknown": { text: "The action is in the route table.", requirements: [] },
  "direction.sender": {
    text: "The participant under test sends only what its role sends: an issuer the on_* actions and SYNC answers, an investor app every other action.",
    requirements: [],
  },
  "context.transaction": { text: "Every message of the journey carries the transaction's transaction_id.", requirements: [] },
  "context.addressing": {
    text: "The context names the workbench and the participant consistently: bap_id/bpp_id never swap, and an application names the same issuer and investor app.",
    requirements: [],
  },
  "idempotency.message-id-reused": { text: "A repeated message_id carries the same body; anything else is not a replay (FD-PWB-0004).", requirements: ["DP-13"] },
  // ── the workbench as issuer or index, judging the investor app ────────────
  "journey.servicing": {
    text: "A servicing request is one the deposit's scheme declares (servicingActionsSupported), in a declared action group, a withdrawal outside the minimum holding period and citing a preview the issuer issued.",
    requirements: [],
  },
  "journey.sequence": { text: "The action is permitted in the application's current state (DP-4: actions may be optional, sequence is not).", requirements: ["DP-4"] },
  "journey.correlation": {
    text: "The correlation chain is consistent: each id agrees with the path and the body, a request names its application's current quote, and a callback names the application of the request it answers.",
    requirements: [],
  },
  "journey.object-unknown": { text: "The object a request names — application, quote, deposit, payment instruction, scheme — is held in this transaction.", requirements: [] },
  "journey.object-owner": {
    text: "An application or deposit is acted on only by the investor app that created it (scenario 52: the signature does not cover the path).",
    requirements: [],
  },
  "journey.version-guard": {
    text: "A version-guarded request carries the application's current version; otherwise FD-PROTOCOL-0011 with the current version in reference. The replay check runs first.",
    requirements: ["FD-IDN-06"],
  },
  "journey.quote-digest": { text: "quoteDigest equals the termsDigest of the application's current quote; otherwise FD-PRODUCT-0011.", requirements: [] },
  "journey.quote-expired": { text: "The quote is within validTill; otherwise FD-PRODUCT-0007.", requirements: [] },
  "journey.established-field": {
    text: "A value established earlier in the application is not contradicted; otherwise FD-PROTOCOL-0012 with a fieldPath.",
    requirements: ["FD-IDN-06"],
  },
  "journey.consent": { text: "A consent-gated request cites a GRANTED consent of the right purpose naming this issuer.", requirements: [] },
  "journey.nomination": { text: "A nomination keeps the scheme's declared limits (FD-PROTOCOL-0013 to 0019).", requirements: [] },
  "journey.quote-request": { text: "A quote request names a scheme, a rate bucket and an amount the issuer offers.", requirements: [] },
  "journey.forced-refusal": { text: "The step's scenario directs the workbench to refuse this request.", requirements: [] },
  "journey.expected-request": {
    text: "The request is the one the flow asks for: the fields the step's scenario names (expectRequest) carry the values the participant declared it would send, such as the flow's scheme or KYC method.",
    requirements: [],
  },
  "journey.correction": {
    text: "A party_submit that answers an issuer-raised ActionRequired says isCorrection: true, so the application is corrected rather than restarted; one with no action open does not.",
    requirements: ["FD-STA-01"],
  },
  "app.expected-refusal": {
    text: "A message the workbench sent to be refused (scenario.expectRefusal: a code, reason, class or ANY) is refused by the participant, with an error that matches.",
    requirements: [],
  },
  "app.acknowledgement": {
    text: "The investor app acknowledges every correct callback and webhook the workbench delivers, echoing its context (Ack).",
    requirements: ["DP-8"],
  },
  "app.redelivery-ack": {
    text: "A redelivered message (same message_id, same bytes) is acknowledged exactly as its first delivery, and has no second effect (scenario 12).",
    requirements: ["DP-13"],
  },
  // ── the workbench as investor app, judging the issuer ──────────────────────
  "callback.in-reply-to": { text: "A callback's inReplyTo names a request the workbench sent in this transaction, of the action the callback answers.", requirements: [] },
  "sync.paired": { text: "A SYNC answer answers a request the workbench sent.", requirements: [] },
  "issuer.version-increment": {
    text: "Accepting a state-changing request moves the application to exactly the version it was decided against plus one (application_create: 1).",
    requirements: ["FD-IDN-06"],
  },
  "issuer.version-not-incremented": { text: "Two different snapshots of an application never share a version: every change increments it.", requirements: ["FD-IDN-06"] },
  "issuer.version-decreased": { text: "A refusal states the application's current version, never an older one than the request was decided against.", requirements: ["FD-IDN-06"] },
  "issuer.expected-refusal": { text: "A request the workbench sent wrong on purpose is refused with the registered code the rule names.", requirements: ["DP-8"] },
  "issuer.unexpected-refusal": { text: "A correct request is not refused.", requirements: ["DP-8"] },
  "issuer.refusal-reference": { text: "FD-PROTOCOL-0011 carries the current applicationVersion in reference.", requirements: ["FD-IDN-06"] },
  "issuer.refusal-field-path": { text: "FD-PROTOCOL-0012 names the contradicted field in fieldPath (scenario 37).", requirements: ["FD-IDN-06", "DP-8"] },
  "issuer.error-catalogue": { text: "Every rejection carries its registered code, with the catalogue's class, reason and retryability (scenario 46).", requirements: ["DP-8"] },
  "issuer.replay-response": { text: "A repeated message_id gets the original response, never a fresh or a stale-state one (scenario 35).", requirements: ["DP-13"] },
  "issuer.identifier-masked": { text: "A response never carries an identifier's value, only maskedValue (Identifier).", requirements: [] },
  "issuer.application-consistent": { text: "The application an issuer returns is the one the request was about, on the quote it holds.", requirements: [] },
  "quote.digest": { text: "The quote's termsDigest is the BLAKE2b-512 of the RFC 8785 form of its binding members (TermsDigest).", requirements: [] },
  "quote.signature": { text: "The quote's signature verifies over its termsDigest with the key signatureKeyId names, from the Registry.", requirements: [] },
  "quote.issuer": { text: "The quote's issuerSubscriberId and signatureKeyId name the issuer that answered.", requirements: [] },
  "quote.validity-window": { text: "validTill is at least 30 minutes after validFrom.", requirements: [] },
  "quote.terms": { text: "The quote prices the scheme, principal, tenure and payout frequency that were requested.", requirements: [] },
  "quote.arithmetic": {
    text: "The quote's effectiveYield and projectedMaturityAmount are the spec's normative computation (Compounding) on the scheme's basis: per-period interest on the day count, rounded to paisa per period.",
    requirements: [],
  },
  "payment.amount": { text: "A payment instruction's amount equals the quoted principal exactly.", requirements: [] },
  "issuer.kyc-standing": {
    text: "kyc_status_read's KycStanding names the issuer that answered, gives retryAfter only with kycRecord UNDETERMINED, and states vkycRequired exactly when the request named a scheme to evaluate it against.",
    requirements: [],
  },
  "issuer.withdrawal-consequences": {
    text: "on_consent_withdraw returns the consent WITHDRAWN and exactly one outcome for each data category it covered: the outcome disclosed at capture (withdrawalConsequences), and a regulatoryBasis for whatever is retained or cannot be unwound.",
    requirements: [],
  },
  "issuer.cancellation": {
    text: "An accepted cancellation leaves the application CANCELLED, or, where funds were realised, REFUND_PENDING with the issuer obliged and the refund-initiation SLA (T+2 business days): cancelling is never a way for money to go missing.",
    requirements: [],
  },
  "issuer.refund": {
    text: "A refund is for the application's payment instruction and its realised amount, back to the source account, masked; its trigger names its cause, its slaDeadline keeps the trigger's SLA, its state only moves forward, and the application it carries is REFUND_PENDING, or REFUNDED once it completes.",
    requirements: [],
  },
  "issuer.refund-visible": {
    text: "payment_read returns every refund raised on the application, in a state no earlier than the last one pushed: a missed on_refund_status is never a lost refund.",
    requirements: ["FD-REF-03"],
  },
  "issuer.state-change": {
    text: "on_application_state_change never moves a terminal application; a REJECTED one carries a coded rejection from the catalogue, and only a REJECTED one does; an application whose funds were realised never ends REJECTED or CANCELLED with no refund.",
    requirements: [],
  },
  "issuer.state-obligation": {
    text: "A non-terminal state the issuer pushes names who owes the next move (obligedParty) and by when (slaDeadline), and the deadline has not already passed.",
    requirements: ["FD-STA-02"],
  },
  "issuer.action-required": {
    text: "on_action_required raises active action types (never a reserved one), each due after it is raised, on an application that is stalled, not failed (ACTION_REQUIRED, or VERIFICATION_PENDING or KYC_PENDING for COMPLETE_VKYC, QUOTE_EXPIRED for RE_QUOTE), and that lists them in actionRequired.",
    requirements: ["FD-STA-01", "FD-ERR-05"],
  },
  "deposit.quoted-terms": {
    text: "The booked deposit carries the quote's terms: principal, rate, yield, tenure, payout, maturity date and amount, withdrawal terms, quoteId and digest (the binding guarantee).",
    requirements: [],
  },
} as const;

export type JourneyRule = keyof typeof JOURNEY_RULES;
