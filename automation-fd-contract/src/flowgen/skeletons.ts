/**
 * Flow skeletons: a flow as a chain of blocks. An item is a block id; `{block, if, cond}` is a
 * conditional block; `{block, each}` repeats a block once per entry of a list placeholder;
 * `{skeleton}` inlines another skeleton. `{kyc}` in a block id names the block by KYC method.
 *
 * FD 0.1.4: nomination is always supported (`SchemeCapabilities.nomination` is required), so the
 * investor either registers nominees (`nom` true) or files the no-nominee declaration.
 */
import type { Params, Skeleton, SkeletonItem } from "./types.js";

// The nomination step, one of two by `nom`; spread into every skeleton that reaches confirm.
const NOM: SkeletonItem[] = [
  { block: "NOMINEE", if: (p: Params) => p.nom !== false, cond: "the investor registers nominees" },
  { block: "NO_NOMINEE", if: (p: Params) => p.nom === false, cond: "the investor declares no nominee" },
];

/** Every skeleton by id; rules name one, and skeletons nest others by id. */
export const SKELETONS: Record<string, Skeleton> = {
  // The shared prefix of every booking: consent, quote, application, eligibility, party, KYC.
  head: {
    title: "Up to KYC",
    chain: [
      "CONSENT",
      "QUOTE",
      "APP_CREATE",
      "ELIG_NTB",
      "PARTY",
      { block: "KYC_{kyc}", cond: "block named by the KYC method" },
      { block: "VKYC", if: (p) => p.vk === "BEFORE_FUNDING", cond: "vkycSequencing = BEFORE_FUNDING" },
    ],
  },
  to_confirm: { title: "Up to confirm", chain: [{ skeleton: "head" }, "ACCOUNT", ...NOM, "CONFIRM"] },
  booking: {
    title: "Booking",
    chain: [{ skeleton: "to_confirm" }, "PAY", { block: "VKYC", if: (p) => p.vk === "AFTER_FUNDING", cond: "vkycSequencing = AFTER_FUNDING" }, "BOOKED"],
  },
  // An existing customer skips the new-to-bank steps (party details, KYC, account).
  booking_etb: { title: "Existing-customer booking", chain: ["CONSENT", "QUOTE", "APP_CREATE", "ELIG_ETB", ...NOM, "CONFIRM", "PAY", "BOOKED"] },
  // `notFirst`, `etbW` mirror kycWaiverRule's firstDepositExcluded and existingRelationshipRequired.
  waived: {
    title: "Booking, video KYC waived",
    chain: [
      { block: "SETUP_NOT_FIRST", if: (p) => p.notFirst === true, cond: "firstDepositExcluded" },
      { skeleton: "booking", if: (p) => p.etbW !== true, cond: "any investor" },
      { skeleton: "booking_etb", if: (p) => p.etbW === true, cond: "existingRelationshipRequired" },
      "CHECK_NO_VKYC",
    ],
  },
  restricted: { title: "Booking within a restricted scheme", chain: [{ skeleton: "booking" }, "CHECK_RESTRICTED"] },
  renewal: { title: "Booking, then renewal", chain: [{ skeleton: "booking" }, "RENEWAL"] },
  cancel: { title: "Booking, then cancel", chain: [{ skeleton: "booking" }, "CANCEL"] },
  cancel_refused: { title: "Booking, then refused cancel", chain: [{ skeleton: "booking" }, "CANCEL_REFUSED"] },
  vkyc_missed: { title: "Funded, video KYC lapses", chain: [{ skeleton: "to_confirm" }, "PAY", "VKYC_MISSED"] },
  cancel_in_vkyc: { title: "Funded, cancelled during video KYC", chain: [{ skeleton: "to_confirm" }, "PAY", "CANCEL_IN_VKYC"] },
  quote_expired: { title: "Quote expires before confirm", chain: [{ skeleton: "head" }, "ACCOUNT", ...NOM, "QUOTE_EXPIRED"] },
  pay_failed: { title: "Payment fails", chain: [{ skeleton: "to_confirm" }, "PAY_FAILED"] },
  deposit_failed: { title: "Funded, deposit creation fails", chain: [{ skeleton: "to_confirm" }, "PAY", "DEPOSIT_FAILED"] },
  resume: { title: "Stall and resume", chain: ["CONSENT", "QUOTE", "APP_CREATE", "RESUME"] },
  duplicate: { title: "Duplicate message", chain: ["CONSENT", "QUOTE", "DUPLICATE"] },
  consent_wd: { title: "Consent withdrawn", chain: ["CONSENT", "QUOTE", "APP_CREATE", "CONSENT_WD"] },
  sig: { title: "Bad signature", chain: ["SIG"] },
  stale: { title: "Stale version", chain: ["CONSENT", "QUOTE", "APP_CREATE", "STALE"] },
  field_refused: {
    title: "Field limit refused",
    chain: [
      // party_submit (Party, Address, …) is reached through the journey; other carriers by setup.
      { skeleton: "pre_app", if: (p) => p.carrier === "party_submit", cond: "carried by party_submit" },
      { block: "ELIG_NTB", if: (p) => p.carrier === "party_submit", cond: "carried by party_submit" },
      { block: "SETUP_REACH", if: (p) => p.carrier !== "party_submit", cond: "another carrier" },
      "FIELD_REFUSED",
    ],
  },
  field_limit: { title: "Field limit kept", chain: ["FIELD_LIMIT"] },
  // `each` skeletons repeat one block per list entry the rule passes (`sla`, `schemes`, `off`, …).
  sla: { title: "SLA commitments", chain: [{ block: "SLA_ITEM", each: "sla" }] },
  discovery: { title: "Discovery", chain: ["DISCOVERY", { block: "DISC_SCHEME", each: "schemes" }] },
  documents: { title: "Documents", chain: [{ skeleton: "booking", if: (p) => p.book === true, cond: "Booking declared: book the deposit first" }, { block: "SETUP_DEPOSIT", if: (p) => p.book !== true, cond: "a deposit already in the sandbox" }, "DOCS"] },
  grievance: { title: "Grievance", chain: ["GRV"] },
  grievance_sla: { title: "Grievance escalation", chain: ["GRV_SLA"] },
  group_off: { title: "Undeclared groups", chain: [{ block: "GROUP_OFF", each: "off" }] },
  // The refused nominee_register comes first; the valid NOMINEE after it shows the journey recovers.
  nominee_limit: { title: "Nominee limit refused", chain: [{ skeleton: "head" }, "ACCOUNT", "NOMINEE_LIMIT", "NOMINEE", "CONFIRM"] },
  nominee_mode: { title: "Nomination mode refused", chain: [{ skeleton: "head" }, "ACCOUNT", "NOMINEE_MODE", "NOMINEE", "CONFIRM"] },
  waiver_miss: { title: "Booking outside the waiver", chain: [{ skeleton: "booking" }, "CHECK_VKYC_REQ"] },
  not_yet: { title: "Scheme before effectiveFrom", chain: ["NOT_YET"] },
  pay_refused: { title: "Payment mode refused", chain: [{ skeleton: "to_confirm" }, "PAY_REFUSED"] },
  kyc_refused: { title: "KYC method refused", chain: ["CONSENT", "QUOTE", "APP_CREATE", "ELIG_NTB", "PARTY", "KYC_REFUSED"] },
  boundary: { title: "Boundary quotes", chain: ["BOUND_MIN", "BOUND_MAX", "BOUND_MULT", "BOUND_TENURE"] },
  arith: { title: "Quote arithmetic", chain: ["ARITH"] },
  offer: { title: "Special offer", chain: ["OFFER"] },
  expired: { title: "Scheme expiry", chain: ["EXPIRED"] },
  svc: {
    title: "Servicing action",
    chain: [
      { skeleton: "booking", if: (p) => p.book === true, cond: "Booking declared: book the deposit first" }, { block: "SETUP_DEPOSIT", if: (p) => p.book !== true, cond: "a deposit already in the sandbox" },
      { block: "SVC_PREVIEW", if: (p) => p.money === true, cond: "a withdrawal (full or partial)" },
      "SVC_CREATE",
      { block: "SVC_PRECLOSED", if: (p) => p.type === "PREMATURE_FULL_WITHDRAWAL", cond: "PREMATURE_FULL_WITHDRAWAL" },
      { block: "SVC_PARTIAL", if: (p) => p.type === "PARTIAL_WITHDRAWAL", cond: "PARTIAL_WITHDRAWAL" },
      "SVC_READ",
    ],
  },
  pw_holding: { title: "Withdrawal inside holding period", chain: [{ skeleton: "booking", if: (p) => p.book === true, cond: "Booking declared: a deposit booked today" }, { block: "SETUP_FRESH", if: (p) => p.book !== true, cond: "a fresh deposit in the sandbox" }, "PW_HOLDING"] },
  pre_app: { title: "Up to the application", chain: ["CONSENT", "QUOTE", "APP_CREATE"] },
  doc_resubmit: {
    title: "Document rejected, corrected without restarting",
    chain: [{ skeleton: "pre_app" }, "ELIG_NTB", "DOC_RESUBMIT", { block: "KYC_{kyc}", cond: "block named by the KYC method" }],
  },
  kyc_lost: { title: "KYC redirect lost", chain: [{ skeleton: "pre_app" }, "ELIG_NTB", "PARTY", "KYC_LOST", "ACCOUNT"] },
  // The lapsed message goes to the participant: an issuer gets a quote_request at once; an app needs
  // an application first (pre_app) before it can be sent a state change.
  ttl: {
    title: "Expired ttl",
    chain: [
      { block: "TTL_ISS", if: (p) => p.iss === true, cond: "issuer under test" },
      { skeleton: "pre_app", if: (p) => p.iss !== true, cond: "investor app under test" },
      { block: "TTL_INV", if: (p) => p.iss !== true, cond: "investor app under test" },
    ],
  },
  digest: { title: "Confirm with the wrong quote digest", chain: [{ skeleton: "head" }, "ACCOUNT", ...NOM, "DIGEST", "CONFIRM"] },
  mismatch: { title: "Value contradicts an established one", chain: [{ skeleton: "head" }, "MISMATCH"] },
  reserved_val: {
    title: "Reserved value rejected",
    chain: [
      { skeleton: "pre_app" },
      "ELIG_NTB",
      { block: "RESV_ISS", if: (p) => p.iss === true, cond: "issuer under test" },
      { block: "RESV_INV", if: (p) => p.iss !== true, cond: "investor app under test" },
    ],
  },
  redeliver: {
    title: "Redelivered message, one effect",
    chain: [
      { skeleton: "to_confirm" },
      { block: "CONFIRM_DUP", if: (p) => p.iss === true, cond: "issuer under test" },
      "PAY",
      "BOOKED",
      { block: "REDELIVER", if: (p) => p.iss !== true, cond: "investor app under test" },
    ],
  },
  blocked: { title: "Eligibility blocked", chain: [{ skeleton: "pre_app" }, "ELIG_BLOCKED"] },
  payout_failed: { title: "Interest payout fails", chain: [{ skeleton: "booking", if: (p) => p.book === true, cond: "Booking declared: book the deposit first" }, { block: "SETUP_DEPOSIT", if: (p) => p.book !== true, cond: "a deposit already in the sandbox" }, "PAYOUT_FAILED"] },
  scheme_wd: { title: "Scheme withdrawn before maturity", chain: [{ skeleton: "booking", if: (p) => p.book === true, cond: "Booking declared: book the deposit first" }, { block: "SETUP_DEPOSIT", if: (p) => p.book !== true, cond: "a deposit already in the sandbox" }, "SCHEME_WD"] },
  kyc_standing: {
    title: "KYC standing read",
    chain: ["CONSENT", "KYC_STANDING", { block: "KYC_UNDET_APP", if: (p) => p.iss !== true, cond: "investor app under test" }],
  },
  no_consent: { title: "No consent", chain: ["QUOTE", "APP_CREATE", "NO_CONSENT"] },
  app_sla: { title: "Application escalates", chain: [{ skeleton: "pre_app" }, "ELIG_NTB", "APP_SLA"] },
  refund_amount: { title: "Paid amount differs, refund", chain: [{ skeleton: "to_confirm" }, "PAY_OVER"] },
  refund_elig: { title: "Not eligible after funding, refund", chain: [{ skeleton: "to_confirm" }, "PAY", "ELIG_AFTER_FUND"] },
  refund_vkyc: { title: "Video KYC rejected after funding, refund", chain: [{ skeleton: "to_confirm" }, "PAY", "VKYC_REJECTED"] },
  svc_refused: { title: "Servicing type refused", chain: ["SVC_REFUSED"] },
  out_of_order: {
    title: "Callbacks out of order",
    chain: [{ skeleton: "pre_app" }, "ELIG_NTB", "PARTY", "KYC_OOO", "ACCOUNT", ...NOM, "CONFIRM", "PAY", "BOOKED", "READ_BACK"],
  },
  answer_times: {
    title: "Answer times",
    chain: [{ skeleton: "pre_app" }, { block: "ANSWER_QUOTE", each: "quoteSamples" }, { block: "ANSWER_READ", each: "readSamples" }],
  },
};
