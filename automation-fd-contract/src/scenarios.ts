/**
 * Certification (M7): the scenario and evidence catalogue.
 *
 * `SCENARIOS` holds the 60 scenarios of the FD docs' "Testing and certification" page
 * (docs-site/docs/getting-started/testing.md), each with the participant role it judges, the
 * operations it exercises, the requirement IDs those operations cite (`x-fd-requirements`),
 * and how the workbench covers it today.
 *
 * `loadScenarioCatalogue(spec)` binds the catalogue to a spec. Requirement IDs are derived
 * there from the spec's requirement map, and `certificationPlan(role, declaration?)` works out
 * what certifying a participant takes: the flows to run, the requirement IDs in scope for its
 * declaration, and — failing closed — every in-scope requirement no runnable flow covers.
 */
import { requirementMapFromSpec, type RequirementMap } from "./requirements.js";
import { deriveRouteTable, type FdRoute } from "./routes.js";
import { actionOf, parseSpec, specOperations, type SpecDocument } from "./spec.js";
import { isRecord } from "./json.js";

/** The participant under test that a scenario judges. */
export const CERTIFICATION_ROLES = ["INVESTOR_APP", "DEPOSIT_ISSUER"] as const;
export type CertificationRole = (typeof CERTIFICATION_ROLES)[number];

/**
 * How the workbench covers a scenario today:
 *
 * - `flow`: a workbench flow runs it end to end (the flows in `flows`).
 * - `edge`: checked on every message of every flow — by fd-gate at the edge (signatures, TTL,
 *   context, direction) or by the engine's envelope rules — with no flow of its own.
 * - `pending-spec`: it needs an FD spec change first (`dependsOn`).
 * - `not-yet`: anything else: the engine, a flow or the workbench itself still lacks a part.
 */
export const SCENARIO_COVERAGE = ["flow", "edge", "pending-spec", "not-yet"] as const;
export type ScenarioCoverage = (typeof SCENARIO_COVERAGE)[number];

/** The FD spec changes certification still waits for (plan §10). */
export const SPEC_DEPENDENCIES = {
  S3: "Sandbox test clock",
  S7: "KYC test identities",
  S8: "Sandbox fixtures",
  S9: "Reconciliation obligation in slaCommitments",
  S10: "Commit before notify",
} as const;
export type SpecDependency = keyof typeof SPEC_DEPENDENCIES;

/** testing.md's headings, in page order. */
export const SCENARIO_GROUPS = [
  "Happy paths",
  "The paths that actually break",
  "Adversarial",
  "Nomination",
  "Withdrawal",
  "State and consistency",
  "Servicing outcomes and nomination rules",
  "ONDC context",
  "ONDC addressing and acknowledgement",
  "One direction per action",
  "Indicative reads and message size",
] as const;

/**
 * The group of the workbench's own scenarios: what certification needs that testing.md does not
 * list yet (cancellation and consent withdrawal). They are numbered from 101, so testing.md can
 * grow without a clash, and are proposed for testing.md.
 */
export const WORKBENCH_SCENARIO_GROUP = "Workbench additions" as const;
export type ScenarioGroup = (typeof SCENARIO_GROUPS)[number] | typeof WORKBENCH_SCENARIO_GROUP;

/** `x-fd-action-groups` in 0.1.4. The catalogue reads the spec's own list; a test pins this one to it. */
export const ACTION_GROUPS = ["DISCOVERY", "BOOKING", "SERVICING", "DOCUMENTS", "GRIEVANCE"] as const;
export type ActionGroup = (typeof ACTION_GROUPS)[number];

/** The booking journey's flow, as fd-protocol's `spec/to_pwb.py` names it. */
export const BOOKING_FLOW_ID = "fd_booking";

/**
 * Each scenario's own flow, by scenario number: the flow ids fd-protocol's `spec/to_pwb.py`
 * writes into the spec branch (`SCENARIO_FLOWS`), so a plan names flows that exist. Keep the two
 * in step. The booking journey's is `BOOKING_FLOW_ID`.
 */
export const SCENARIO_FLOW_IDS: Readonly<Record<number, string>> = Object.freeze({
  6: "fd_quote_expired",
  8: "fd_document_rejected",
  11: "fd_vkyc_window_lapsed",
  12: "fd_redelivered_booking",
  34: "fd_stale_version",
  35: "fd_replayed_request",
  36: "fd_replaced_quote_digest",
  37: "fd_party_conflict",
  38: "fd_out_of_order",
  101: "fd_cancelled_after_funding",
  102: "fd_consent_withdrawn",
  103: "fd_answer_times",
});

/** A scenario's own flow id (`SCENARIO_FLOW_IDS`). Throws for a scenario that has none. */
export function scenarioFlowId(n: number): string {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`scenario number ${n} is not a positive integer`);
  const id = SCENARIO_FLOW_IDS[n];
  if (id === undefined) throw new RangeError(`scenario ${n} has no flow of its own`);
  return id;
}

/**
 * The actions of the `fd_booking` flow, in order: fd-protocol `spec/to_pwb.py`'s
 * `BOOKING_JOURNEY`. Keep the two in step.
 */
export const BOOKING_FLOW_ACTIONS = [
  "consent_grant",
  "quote_request",
  "application_create",
  "on_application_create",
  "eligibility_check",
  "on_eligibility_check",
  "party_submit",
  "on_party_submit",
  "kyc_initiate",
  "on_kyc_initiate",
  "on_kyc_status",
  "account_link",
  "on_account_link",
  "nominee_register",
  "on_nominee_register",
  "application_confirm",
  "on_application_confirm",
  "payment_instruct",
  "on_payment_instruct",
  "on_payment_status",
  "on_deposit_booked",
  "application_read",
] as const;

export type LicenceType = "SCB" | "SFB" | "NBFC_D";

/** What else, beyond its actions' action groups, must be declared for a scenario to be in scope. */
export interface ScenarioScope {
  /** Any of these in `capabilities.servicingActionsSupported` (both roles). */
  servicingActions?: readonly string[];
  /** Issuer only: `capabilities.etbCheckSupported: true`. */
  etbCheckSupported?: true;
  /** Issuer only: one of these `regulatoryLicence.licenceType`s. An undeclared licence keeps the scenario in scope. */
  licenceTypes?: readonly LicenceType[];
}

export interface Scenario {
  /** testing.md's number, 1–60. */
  n: number;
  title: string;
  group: ScenarioGroup;
  /**
   * The participant under test the scenario judges. For a `flow` scenario, only the roles its
   * flow judges; `notes` says what the other role's half needs.
   */
  roles: CertificationRole[];
  /**
   * The `x-fd-requirements` of `actions`, a callback answering for its request's
   * (`requirementsFor(action, { inheritFromRequest: true })`), sorted. Derived from the
   * requirement map, never typed by hand.
   */
  requirementIds: string[];
  coverage: ScenarioCoverage;
  /** The workbench flows that run it (coverage `flow` only). */
  flows: string[];
  /** The spec changes it waits for (coverage `pending-spec` only). */
  dependsOn?: SpecDependency[];
  notes?: string;
  /**
   * The operations the scenario is about — the source of `requirementIds`. Empty when the rule
   * applies to every message (transport, context, direction). A flow also runs the booking
   * steps that lead up to them; scenario 1 accounts for those.
   */
  actions: string[];
  scope?: ScenarioScope;
}

type Definition = Omit<Scenario, "requirementIds">;

const BOTH: CertificationRole[] = ["INVESTOR_APP", "DEPOSIT_ISSUER"];
const APP: CertificationRole[] = ["INVESTOR_APP"];
const ISSUER: CertificationRole[] = ["DEPOSIT_ISSUER"];

const WITHDRAWALS = ["PARTIAL_WITHDRAWAL", "PREMATURE_FULL_WITHDRAWAL"];
const EDGE_NOTE =
  "Checked on every message the participant sends, in every flow: a message that breaks it is refused and the run fails. The participant's own refusal of such a message, as receiver, is not exercised.";

const DEFINITIONS: Definition[] = [
  // ── Happy paths ──────────────────────────────────────────────────────────
  {
    n: 1,
    title: "New investor, cumulative deposit, KYC before funding, booked",
    group: "Happy paths",
    roles: BOTH,
    actions: [...BOOKING_FLOW_ACTIONS],
    coverage: "flow",
    flows: [BOOKING_FLOW_ID],
    notes:
      "The booking flow, ending with the application read back (application_read, BOOKING; deposit_read is SERVICING, which a booking-only issuer may refuse). Against a real issuer, its hosted KYC needs a test identity (S7) or a person to complete it; the read-back presumes the issuer commits before it notifies (S10).",
  },
  {
    n: 2,
    title: "Existing customer (ETB_CONFIRMED), abbreviated journey, booked",
    group: "Happy paths",
    roles: BOTH,
    actions: [
      "consent_grant",
      "quote_request",
      "application_create",
      "on_application_create",
      "eligibility_check",
      "on_eligibility_check",
      "application_confirm",
      "on_application_confirm",
      "payment_instruct",
      "on_payment_instruct",
      "on_payment_status",
      "on_deposit_booked",
    ],
    coverage: "pending-spec",
    flows: [],
    dependsOn: ["S7"],
    scope: { etbCheckSupported: true },
    notes:
      "Investor app: a flow is enough — the engine answers ETB_CONFIRMED (userInputs.eligibilityStatus). Issuer: needs an identity it holds as an existing customer (S7), and is in scope only when it declares etbCheckSupported.",
  },
  {
    n: 3,
    title: "Non-cumulative deposit with a quarterly payout schedule",
    group: "Happy paths",
    roles: BOTH,
    actions: ["quote_request", "application_create", "on_application_create", "application_confirm", "on_application_confirm", "on_deposit_booked", "deposit_read", "on_lifecycle_event"],
    coverage: "pending-spec",
    flows: [],
    dependsOn: ["S3", "S8"],
    notes: "Needs a non-cumulative scheme in the sandbox (S8) and, for the payouts, a test clock (S3). The engine prices no payout schedule yet.",
  },
  {
    n: 4,
    title: "Auto-renewal at maturity, producing a child deposit with parentDepositId",
    group: "Happy paths",
    roles: BOTH,
    actions: ["on_lifecycle_event", "deposit_read", "deposit_events_read"],
    coverage: "pending-spec",
    flows: [],
    dependsOn: ["S3", "S8"],
    notes: "Maturity inside a run needs the test clock (S3) and an auto-renewing deposit in the sandbox (S8).",
  },
  {
    n: 5,
    title: "Premature withdrawal, previewed then executed — the statement equals the preview",
    group: "Happy paths",
    roles: BOTH,
    actions: ["servicing_request_preview", "servicing_request_create", "on_servicing_request", "servicing_request_read", "on_lifecycle_event", "deposit_read"],
    coverage: "not-yet",
    flows: [],
    scope: { servicingActions: ["PREMATURE_FULL_WITHDRAWAL"] },
    notes: "The booking flow leaves a deposit to withdraw; the engine does not draft servicing yet. It checks codes and shapes; the figures are Phase 2.",
  },

  // ── The paths that actually break ───────────────────────────────────────
  {
    n: 6,
    title: "Quote expires mid-journey → QUOTE_EXPIRED → re-quote with previousQuoteId; the investor does not restart",
    group: "The paths that actually break",
    roles: APP,
    actions: ["quote_request", "application_confirm", "on_application_confirm", "application_read"],
    coverage: "flow",
    flows: [scenarioFlowId(6)],
    notes:
      "The workbench, as issuer, refuses the confirmation with FD-PRODUCT-0007; the app must re-quote and confirm again. The issuer half — refusing a quote that really expired — needs one to expire inside a run: the test clock (S3).",
  },
  {
    n: 7,
    title: "Investor abandons at KYC, returns on another device → application_resume",
    group: "The paths that actually break",
    roles: BOTH,
    actions: ["application_resume", "application_read", "kyc_initiate", "on_kyc_initiate"],
    coverage: "not-yet",
    flows: [],
    notes: "The engine serves application_resume as issuer but does not draft it as investor app; no flow yet.",
  },
  {
    n: 8,
    title: "Document rejected → on_action_required with RESUBMIT_DOCUMENT → correction without reset",
    group: "The paths that actually break",
    roles: APP,
    actions: ["on_action_required", "party_submit", "on_party_submit"],
    coverage: "flow",
    flows: [scenarioFlowId(8)],
    notes:
      "The workbench, as issuer, raises RESUBMIT_DOCUMENT during KYC; the app must correct with party_submit, isCorrection: true, on the version the action moved the application to, and the journey books on the same application. The issuer half needs a KYC test identity whose document it rejects (S7); scenario 101 runs the issuer's own on_action_required (COMPLETE_VKYC).",
  },
  {
    n: 9,
    title: "KYC redirect lost — the server leg alone must move the journey",
    group: "The paths that actually break",
    roles: APP,
    actions: ["kyc_initiate", "on_kyc_initiate", "on_kyc_status"],
    coverage: "flow",
    flows: [BOOKING_FLOW_ID],
    notes:
      "The workbench never returns a browser redirect, so in the booking flow an app can move only on the on_kyc_status webhook. The issuer half — sending on_kyc_status when the browser never comes back — needs a KYC test identity (S7).",
  },
  {
    n: 10,
    title: "Payment fails after instruction → on_payment_status failure → no deposit, no stuck PENDING",
    group: "The paths that actually break",
    roles: BOTH,
    actions: ["payment_instruct", "on_payment_instruct", "on_payment_status", "payment_read", "application_read"],
    coverage: "pending-spec",
    flows: [],
    dependsOn: ["S8", "S9"],
    notes:
      "Investor app: the engine sends a FAILED on_payment_status (userInputs.paymentState) — no flow yet — and 'no stuck PENDING' after a withheld webhook needs the app's reconciliation window (S9). Issuer: needs a sandbox payment that fails (S8).",
  },
  {
    n: 11,
    title: "Payment realised but VKYC window breached → REFUND_PENDING → on_refund_status",
    group: "The paths that actually break",
    roles: APP,
    actions: ["on_payment_status", "on_application_state_change", "on_action_required", "on_refund_status", "payment_read"],
    coverage: "flow",
    flows: [scenarioFlowId(11)],
    notes:
      "The workbench, as issuer, realises the payment, holds the application VERIFICATION_PENDING with COMPLETE_VKYC, lets the window lapse (REFUND_PENDING), and pushes the refund to the source account, INITIATED then COMPLETED (REFUNDED); the app acknowledges each and reads the refund back on payment_read. The issuer half needs the window to lapse inside a run (S3) on a scheme with VKYC after funding (S8); scenario 101 runs the issuer's refund through a cancellation instead.",
  },
  {
    n: 12,
    title: "Redelivered on_deposit_booked → exactly one deposit, one portfolio row, one notification",
    group: "The paths that actually break",
    roles: APP,
    actions: ["on_deposit_booked"],
    coverage: "flow",
    flows: [scenarioFlowId(12)],
    notes:
      "The workbench, as issuer, delivers on_deposit_booked five times concurrently with one message_id; every receipt must be the same ACK. Checking that the app then shows exactly one deposit needs a read-back of the app (S9).",
  },
  {
    n: 13,
    title: "Interest payout fails on a closed account → INTEREST_PAYOUT_FAILED, not silence",
    group: "The paths that actually break",
    roles: BOTH,
    actions: ["on_lifecycle_event", "deposit_events_read"],
    coverage: "pending-spec",
    flows: [],
    dependsOn: ["S3", "S8"],
    notes: "A payout date inside a run needs the test clock (S3); a non-cumulative deposit with a closed payout account, sandbox fixtures (S8).",
  },
  {
    n: 14,
    title: "Scheme withdrawn before maturity → MATURITY_DUE names the substitute or the credit decision, in advance",
    group: "The paths that actually break",
    roles: BOTH,
    actions: ["on_lifecycle_event", "deposit_events_read"],
    coverage: "pending-spec",
    flows: [],
    dependsOn: ["S3", "S8"],
    notes: "Needs maturity approaching inside a run (S3) and a withdrawn scheme in the sandbox (S8).",
  },
  {
    n: 15,
    title: "Action sent outside a declaration → PARTICIPANT class error",
    group: "The paths that actually break",
    roles: BOTH,
    actions: [],
    coverage: "not-yet",
    flows: [],
    notes:
      "DP-5, any action. Issuer: must refuse with a PARTICIPANT class error; investor app: must not send outside the counterparty's declaration (read with discovery_capability_read). The engine rule is M6 work; no flow yet.",
  },
  {
    n: 16,
    title: "Unsupported enum value received → rejected with ELIGIBILITY or PRODUCT, not processed",
    group: "The paths that actually break",
    roles: BOTH,
    actions: ["quote_request", "party_submit", "on_party_submit"],
    coverage: "not-yet",
    flows: [],
    notes: "The reserved values are x-fd-reserved-values. The engine does not judge them yet (M6), and no flow sends one.",
  },

  // ── Adversarial ──────────────────────────────────────────────────────────
  {
    n: 17,
    title: "Tampered body, valid signature header → rejected",
    group: "Adversarial",
    roles: BOTH,
    actions: [],
    coverage: "edge",
    flows: [],
    notes: `fd-gate verifies the signature and digest of every message (FD-PWB-0010…0016). ${EDGE_NOTE}`,
  },
  {
    n: 18,
    title: "Expired ttl on an otherwise valid message → rejected",
    group: "Adversarial",
    roles: BOTH,
    actions: [],
    coverage: "edge",
    flows: [],
    notes: `fd-gate refuses a message past context.timestamp + ttl (FD-PWB-0025). ${EDGE_NOTE}`,
  },
  {
    n: 19,
    title: "Eligibility check attempted with no consent → refused",
    group: "Adversarial",
    roles: ISSUER,
    actions: ["eligibility_check", "on_eligibility_check"],
    coverage: "not-yet",
    flows: [],
    notes: "Issuer: the workbench would send eligibility_check before consent_grant. The investor app's side — never sending it without consent — is judged by the engine in every booking run.",
  },
  {
    n: 20,
    title: "Booking attempted at a rate other than the quoted one → refused",
    group: "Adversarial",
    roles: ISSUER,
    actions: ["application_confirm", "on_application_confirm"],
    coverage: "not-yet",
    flows: [],
    notes: "The binding guarantee itself — the deposit booked on the quoted terms — is judged in every booking run in which the workbench plays the investor app.",
  },

  // ── Nomination ───────────────────────────────────────────────────────────
  {
    n: 21,
    title: "Minor nominee without an appointee → accepted, or APPOINTEE_REQUIRED when the scheme requires one",
    group: "Nomination",
    roles: ISSUER,
    actions: ["nominee_register", "on_nominee_register"],
    coverage: "not-yet",
    flows: [],
    notes: "The expected outcome follows the scheme's capabilities.nomination.appointeeForMinorNominee.",
  },
  {
    n: 22,
    title: "Minor nominee with an appointee naming the minor in actsFor → accepted; the acknowledgement marks isMinor and lists the appointee",
    group: "Nomination",
    roles: ISSUER,
    actions: ["nominee_register", "on_nominee_register", "on_deposit_booked"],
    coverage: "not-yet",
    flows: [],
  },
  {
    n: 23,
    title: "Five nominees → rejected by the schema; at the issuer NOMINEE_LIMIT_EXCEEDED with a fieldPath, never truncated",
    group: "Nomination",
    roles: ISSUER,
    actions: ["nominee_register", "on_nominee_register"],
    coverage: "not-yet",
    flows: [],
  },
  {
    n: 24,
    title: "Successive nomination with an allocation → rejected",
    group: "Nomination",
    roles: ISSUER,
    actions: ["nominee_register", "on_nominee_register"],
    coverage: "not-yet",
    flows: [],
  },
  {
    n: 25,
    title: "NOMINEE_UPDATE with a complete replacement nomination → completed, with nomineeAcknowledgement",
    group: "Nomination",
    roles: BOTH,
    actions: ["servicing_request_create", "on_servicing_request"],
    coverage: "not-yet",
    flows: [],
    scope: { servicingActions: ["NOMINEE_UPDATE"] },
    notes: "The engine does not draft servicing yet.",
  },

  // ── Withdrawal ───────────────────────────────────────────────────────────
  {
    n: 26,
    title: "Partial withdrawal previewed, then executed inside its validity → the statement equals the preview; the deposit stays ACTIVE",
    group: "Withdrawal",
    roles: BOTH,
    actions: ["servicing_request_preview", "servicing_request_create", "on_servicing_request", "on_lifecycle_event", "deposit_read"],
    coverage: "not-yet",
    flows: [],
    scope: { servicingActions: ["PARTIAL_WITHDRAWAL"] },
    notes: "The engine does not draft servicing yet; it will check codes and shapes, the figures being Phase 2.",
  },
  {
    n: 27,
    title: "Expired preview → PREVIEW_EXPIRED",
    group: "Withdrawal",
    roles: ISSUER,
    actions: ["servicing_request_preview", "servicing_request_create", "on_servicing_request"],
    coverage: "pending-spec",
    flows: [],
    dependsOn: ["S3"],
    scope: { servicingActions: WITHDRAWALS },
    notes: "A preview expiring inside a run needs the test clock (S3).",
  },
  {
    n: 28,
    title: "Withdrawal below the minimum, or a remainder below it → WITHDRAWAL_BELOW_MINIMUM or REMAINDER_BELOW_MINIMUM, with a fieldPath",
    group: "Withdrawal",
    roles: ISSUER,
    actions: ["servicing_request_preview", "servicing_request_create", "on_servicing_request"],
    coverage: "not-yet",
    flows: [],
    scope: { servicingActions: ["PARTIAL_WITHDRAWAL"] },
  },
  {
    n: 29,
    title: "Non-cumulative deposit → excessInterestRecovered deducted",
    group: "Withdrawal",
    roles: ISSUER,
    actions: ["servicing_request_preview", "servicing_request_create", "on_servicing_request"],
    coverage: "pending-spec",
    flows: [],
    dependsOn: ["S3", "S8"],
    scope: { servicingActions: WITHDRAWALS },
    notes: "Needs a non-cumulative deposit in the sandbox (S8) that has already paid interest (S3).",
  },
  {
    n: 30,
    title: "NBFC-D emergency withdrawal inside the lock-in → capped, without interest; evidence through actionUrl, never in the payload",
    group: "Withdrawal",
    roles: BOTH,
    actions: ["servicing_request_preview", "servicing_request_create", "on_servicing_request"],
    coverage: "not-yet",
    flows: [],
    scope: { servicingActions: WITHDRAWALS, licenceTypes: ["NBFC_D"] },
    notes: "An NBFC-D issuer only. A deposit just booked is inside the lock-in, so no clock is needed.",
  },
  {
    n: 31,
    title: "Replayed withdrawal request → one debit, the original response replayed",
    group: "Withdrawal",
    roles: ISSUER,
    actions: ["servicing_request_create", "on_servicing_request"],
    coverage: "not-yet",
    flows: [],
    scope: { servicingActions: WITHDRAWALS },
  },
  {
    n: 32,
    title: "A second withdrawal while one is in flight → REQUEST_IN_PROGRESS",
    group: "Withdrawal",
    roles: ISSUER,
    actions: ["servicing_request_create", "on_servicing_request", "servicing_request_read"],
    coverage: "not-yet",
    flows: [],
    scope: { servicingActions: WITHDRAWALS },
  },
  {
    n: 33,
    title: "REBOOKED remainder → the deposit closes with closure.successorDepositId; the new deposit carries parentDepositId",
    group: "Withdrawal",
    roles: BOTH,
    actions: ["servicing_request_create", "on_servicing_request", "on_lifecycle_event", "deposit_read"],
    coverage: "not-yet",
    flows: [],
    scope: { servicingActions: ["PARTIAL_WITHDRAWAL"] },
  },

  // ── State and consistency ────────────────────────────────────────────────
  {
    n: 34,
    title: "Confirm against a stale version → FD-PROTOCOL-0011 with the current version in reference; the app re-reads, re-quotes and confirms",
    group: "State and consistency",
    roles: ISSUER,
    actions: ["application_confirm", "on_application_confirm", "application_read", "quote_request"],
    coverage: "flow",
    flows: [scenarioFlowId(34)],
    notes:
      "Issuer under test: the workbench confirms with a stale applicationVersion, expects 0011 naming the current version, and reads it back (which presumes commit before notify, S10). The investor-app half — the workbench refuses with 0011 and the app re-reads, re-quotes and confirms — has no flow: the app's own version is current, so the issuer must first move the application on unseen. Scenario 6 runs the app's re-quote and re-confirm.",
  },
  {
    n: 35,
    title: "Replayed guarded request → the original response, never a stale-state error",
    group: "State and consistency",
    roles: ISSUER,
    actions: ["application_confirm", "on_application_confirm"],
    coverage: "flow",
    flows: [scenarioFlowId(35)],
    notes: "The workbench, as investor app, re-sends a version-guarded request with its original message_id after the version has moved on; the issuer must replay the original answer.",
  },
  {
    n: 36,
    title: "Confirm or pay with the digest of a replaced quote → FD-PRODUCT-0011",
    group: "State and consistency",
    roles: ISSUER,
    actions: ["quote_request", "application_confirm", "on_application_confirm"],
    coverage: "flow",
    flows: [scenarioFlowId(36)],
    notes: "The workbench, as investor app, re-quotes, then confirms with the replaced quote's digest. The same check guards payment_instruct.",
  },
  {
    n: 37,
    title: "A second party_submit with a different PAN → FD-PROTOCOL-0012 with a fieldPath; the established value stands",
    group: "State and consistency",
    roles: ISSUER,
    actions: ["party_submit", "on_party_submit"],
    coverage: "flow",
    flows: [scenarioFlowId(37)],
  },
  {
    n: 38,
    title: "Callbacks delivered out of order → the investor app keeps the highest version and discards the older snapshot",
    group: "State and consistency",
    roles: APP,
    actions: ["on_kyc_initiate", "on_kyc_status"],
    coverage: "flow",
    flows: [scenarioFlowId(38)],
    notes: "The workbench, as issuer, delivers an older application snapshot after a newer one; the app's next guarded request must carry the highest version.",
  },

  // ── Servicing outcomes and nomination rules ──────────────────────────────
  {
    n: 39,
    title: "party_submit carrying a NOMINEE or APPOINTEE party → rejected by the schema",
    group: "Servicing outcomes and nomination rules",
    roles: ISSUER,
    actions: ["party_submit", "on_party_submit"],
    coverage: "not-yet",
    flows: [],
  },
  {
    n: 40,
    title: "Nomination authenticated by a method the scheme does not accept → FD-PROTOCOL-0019 with a fieldPath",
    group: "Servicing outcomes and nomination rules",
    roles: ISSUER,
    actions: ["nominee_register", "on_nominee_register"],
    coverage: "not-yet",
    flows: [],
    notes: "The engine enforces FD-PROTOCOL-0013–0019 when it plays the issuer; no flow sends such a nomination to an issuer yet.",
  },
  {
    n: 41,
    title: "Non-resident nominee with an overseas address → accepted; a non-resident holder → rejected",
    group: "Servicing outcomes and nomination rules",
    roles: ISSUER,
    actions: ["nominee_register", "on_nominee_register", "party_submit", "on_party_submit"],
    coverage: "not-yet",
    flows: [],
  },
  {
    n: 42,
    title: "NOMINEE_UPDATE with the opt-out → completed; nomineeAcknowledgement carries the noNomineeDeclaration",
    group: "Servicing outcomes and nomination rules",
    roles: BOTH,
    actions: ["servicing_request_create", "on_servicing_request"],
    coverage: "not-yet",
    flows: [],
    scope: { servicingActions: ["NOMINEE_UPDATE"] },
  },
  {
    n: 43,
    title: "Standard withdrawal preview inside an NBFC-D lock-in → FD-SERVICING-0005 WITHIN_LOCK_IN; the critical-illness route stalls in ACTION_REQUIRED",
    group: "Servicing outcomes and nomination rules",
    roles: BOTH,
    actions: ["servicing_request_preview", "servicing_request_create", "on_servicing_request", "servicing_request_read"],
    coverage: "not-yet",
    flows: [],
    scope: { servicingActions: WITHDRAWALS, licenceTypes: ["NBFC_D"] },
    notes: "An NBFC-D issuer only; nothing medical may travel in a payload.",
  },
  {
    n: 44,
    title: "Maturity instruction changed after instructionChangeableUntil → FD-SERVICING-0011",
    group: "Servicing outcomes and nomination rules",
    roles: ISSUER,
    actions: ["servicing_request_create", "on_servicing_request", "on_lifecycle_event"],
    coverage: "pending-spec",
    flows: [],
    dependsOn: ["S3"],
    scope: { servicingActions: ["MATURITY_INSTRUCTION_UPDATE"] },
    notes: "instructionChangeableUntil passing inside a run needs the test clock (S3).",
  },
  {
    n: 45,
    title: "NOMINEE_UPDATE or DOCUMENT_REQUEST previewed → previewApplicable: false and no figures, not an error",
    group: "Servicing outcomes and nomination rules",
    roles: ISSUER,
    actions: ["servicing_request_preview"],
    coverage: "not-yet",
    flows: [],
    scope: { servicingActions: ["NOMINEE_UPDATE", "DOCUMENT_REQUEST"] },
  },
  {
    n: 46,
    title: "Every rejection carries its registered code",
    group: "Servicing outcomes and nomination rules",
    roles: BOTH,
    actions: [],
    coverage: "edge",
    flows: [],
    notes:
      "The engine checks every Error and NACK a participant sends against the catalogue (ack.error-catalogue), in every flow; fd_stale_version, fd_replaced_quote_digest and fd_party_conflict provoke an issuer's rejections.",
  },

  // ── ONDC context ─────────────────────────────────────────────────────────
  {
    n: 47,
    title: "Dotted action name (quote.request) → rejected",
    group: "ONDC context",
    roles: BOTH,
    actions: [],
    coverage: "edge",
    flows: [],
    notes: `context.action must be ^[a-z][a-z0-9_]*$ and the route's action. ${EDGE_NOTE}`,
  },
  {
    n: 48,
    title: "version with a pre-release label (0.1.4-draft) → rejected",
    group: "ONDC context",
    roles: BOTH,
    actions: [],
    coverage: "edge",
    flows: [],
    notes: `context.version is digits and dots, and the table's release. ${EDGE_NOTE}`,
  },
  {
    n: 49,
    title: "http:// in bap_uri or bpp_uri → rejected",
    group: "ONDC context",
    roles: BOTH,
    actions: [],
    coverage: "edge",
    flows: [],
    notes: EDGE_NOTE,
  },
  {
    n: 50,
    title: "bpp_id and bpp_uri left out → rejected, except on a discovery_schemes_query broadcast; one without the other → rejected",
    group: "ONDC context",
    roles: BOTH,
    actions: [],
    coverage: "edge",
    flows: [],
    notes: EDGE_NOTE,
  },

  // ── ONDC addressing and acknowledgement ──────────────────────────────────
  {
    n: 51,
    title: "context.action is not the action its path declares → NACK with a PROTOCOL class error",
    group: "ONDC addressing and acknowledgement",
    roles: BOTH,
    actions: [],
    coverage: "edge",
    flows: [],
    notes: EDGE_NOTE,
  },
  {
    n: 52,
    title: "A read or action naming a deposit held through another investor app → refused, never the deposit",
    group: "ONDC addressing and acknowledgement",
    roles: ISSUER,
    actions: ["deposit_read"],
    coverage: "not-yet",
    flows: [],
    notes: "Needs a second investor-app identity in one run, to read as another app a deposit booked through the first.",
  },
  {
    n: 53,
    title: "An accepted asynchronous request → HTTP 202, ACK, the received context echoed, no fdEnvelope and no business data",
    group: "ONDC addressing and acknowledgement",
    roles: ISSUER,
    actions: [],
    coverage: "edge",
    flows: [],
    notes: "The engine's acknowledgement and HTTP-status rules judge every ACK an issuer returns that the judge is given, in every flow.",
  },
  {
    n: 54,
    title: "A rejected SYNC request → HTTP 200 with a NACK carrying the FD Error, not a 4xx",
    group: "ONDC addressing and acknowledgement",
    roles: ISSUER,
    actions: ["quote_request"],
    coverage: "not-yet",
    flows: [],
    notes: "The HTTP-status rule runs on every SYNC answer, but no flow provokes a SYNC refusal yet — a quote for an amount outside the scheme's bounds would; testing.md's example is a withdrawal preview below the minimum.",
  },
  {
    n: 55,
    title: "A request the gateway refuses (an unregistered bpp_id) → a Gateway NACK with a five-digit code, handled by range",
    group: "ONDC addressing and acknowledgement",
    roles: APP,
    actions: [],
    coverage: "not-yet",
    flows: [],
    notes: "Needs the workbench to stand in for the ONDC gateway.",
  },

  // ── One direction per action ─────────────────────────────────────────────
  {
    n: 56,
    title: "An issuer sends grievance_update → rejected: an action without on_ is the investor app's",
    group: "One direction per action",
    roles: ISSUER,
    actions: [],
    coverage: "edge",
    flows: [],
    notes: `fd-gate refuses a message whose originatorRole is not its action's direction (FD-PWB-0023); the rule holds for every action. ${EDGE_NOTE}`,
  },
  {
    n: 57,
    title: "A grievance resolved by the issuer → on_grievance_status RESOLVED with a resolution; the investor app answers with grievance_update",
    group: "One direction per action",
    roles: BOTH,
    actions: ["grievance_raise", "on_grievance_raise", "on_grievance_status", "grievance_update", "on_grievance_update"],
    coverage: "not-yet",
    flows: [],
    notes: "The engine does not draft grievances yet.",
  },
  {
    n: 58,
    title: "The issuer overruns an SLA → the investor app sends sla_escalation to the issuer",
    group: "One direction per action",
    roles: BOTH,
    actions: ["sla_escalation", "on_sla_escalation"],
    coverage: "not-yet",
    flows: [],
    notes: "The workbench, as issuer, could overrun a short SLA (eligibility_check: 30 seconds) on purpose; the engine does not draft or judge sla_escalation yet.",
  },

  // ── Indicative reads and message size ────────────────────────────────────
  {
    n: 59,
    title: "kyc_status_read says KYC is held, but the issuer then needs VKYC → the app follows the signed callback, not the read",
    group: "Indicative reads and message size",
    roles: BOTH,
    actions: ["kyc_status_read", "kyc_initiate", "on_kyc_initiate", "on_kyc_status", "on_action_required"],
    coverage: "pending-spec",
    flows: [],
    dependsOn: ["S7"],
    notes: "Investor app: the engine can answer kyc_status_read and then ask for VKYC; no flow yet. Issuer: needs a test identity for which it asks for VKYC (S7).",
  },
  {
    n: 60,
    title: "A document over 8 MiB → sent by url with urlExpiresAt; inline, the gateway would refuse it with 413",
    group: "Indicative reads and message size",
    roles: ISSUER,
    actions: ["document_read", "document_list"],
    coverage: "not-yet",
    flows: [],
    notes: "The engine does not draft document reads yet.",
  },
];

/**
 * The workbench's own scenarios (`WORKBENCH_SCENARIO_GROUP`): booking-scope operations
 * certification must see run, which no testing.md scenario names yet.
 */
const ADDITIONS: Definition[] = [
  {
    n: 101,
    title: "Investor cancels after funding, while VKYC is outstanding → REFUND_PENDING → on_refund_status to the source account, visible on payment_read",
    group: WORKBENCH_SCENARIO_GROUP,
    roles: BOTH,
    actions: [
      "on_payment_status",
      "on_application_state_change",
      "on_action_required",
      "application_cancel",
      "on_application_cancel",
      "on_refund_status",
      "payment_read",
    ],
    coverage: "flow",
    flows: [scenarioFlowId(101)],
    notes:
      "The booking up to the realised payment; the issuer holds the application VERIFICATION_PENDING (on_application_state_change) and raises COMPLETE_VKYC (on_action_required); the investor cancels instead (application_cancel → REFUND_PENDING, the issuer obliged, T+2 business days); the issuer pushes the refund to the source account (on_refund_status) and payment_read returns it. Against a real issuer, it needs a scheme whose VKYC follows funding (vkycSequencing AFTER_FUNDING or EITHER) and a deposit the video leg is not waived for: that is what holds a funded application unbooked. An issuer with no such scheme needs its sandbox to hold the booking after realisation (S8).",
  },
  {
    n: 102,
    title: "Consent withdrawn after booking → on_consent_withdraw: each data category's outcome, as disclosed at capture, with the regulatory basis for what is kept",
    group: WORKBENCH_SCENARIO_GROUP,
    roles: BOTH,
    actions: ["consent_withdraw", "on_consent_withdraw"],
    coverage: "flow",
    flows: [scenarioFlowId(102)],
    notes:
      "The booking flow, then the investor withdraws the DEPOSIT_BOOKING consent. The issuer states the consent WITHDRAWN and one outcome per data category: what was disclosed at capture (withdrawalConsequences — the booked deposit cannot be unwound), and a regulatoryBasis for whatever it keeps (FD-CON-05). The app must withdraw as the party that granted the consent.",
  },
  {
    n: 103,
    title: "SYNC answer times: enough timed answers to every SYNC action the issuer answers to score its published P95",
    group: WORKBENCH_SCENARIO_GROUP,
    roles: ISSUER,
    actions: ["quote_request", "application_read", "kyc_status_read"],
    coverage: "flow",
    flows: [scenarioFlowId(103)],
    notes:
      "Certification scores an issuer's SYNC answer times by nearest-rank P95 over at least 20 samples per action (sla.ts); fewer is INSUFFICIENT_SAMPLES, which refuses the certificate. After consent and an application, the workbench, as investor app, sends quote_request (P95 ≤ 3 s), application_read (P95 ≤ 2 s) and kyc_status_read (P95 ≤ 5 s) the converter's ANSWER_TIME_SAMPLES times each, every answer judged as any other. An investor app answers no SYNC call, so no answer-time SLA binds it: this scenario is the issuer's only.",
  },
];

/**
 * The requirement IDs of each scenario, derived from fd-protocol `28394cb`'s requirement map
 * (the vendored `test/fixtures/ondc-fd-protocol.yaml`) by `scenarioRequirementIds`.
 * test/scenarios.test.ts derives them again and fails on any difference; regenerate them from
 * `loadScenarioCatalogue(spec).scenarios` when the spec changes.
 */
const PINNED_REQUIREMENT_IDS: Readonly<Record<number, readonly string[]>> = {
  1: [
    "DP-13", "DP-7", "DP-9", "FD-CAP-02", "FD-CON-01", "FD-CON-02", "FD-CON-03", "FD-CON-04", "FD-CON-06",
    "FD-CON-08", "FD-DOC-01", "FD-IDN-02", "FD-IDN-03", "FD-IDN-06", "FD-JRN-00", "FD-JRN-02", "FD-JRN-03",
    "FD-KYC-01", "FD-KYC-02", "FD-KYC-03", "FD-KYC-04", "FD-KYC-05", "FD-KYC-06", "FD-KYC-07", "FD-KYC-08",
    "FD-KYC-09", "FD-LIF-01", "FD-LIF-02", "FD-MOD-01", "FD-MOD-02", "FD-MOD-03", "FD-MOD-04", "FD-MOD-07",
    "FD-MOD-08", "FD-MOD-09", "FD-PAY-01", "FD-PAY-02", "FD-PAY-03", "FD-PAY-04", "FD-PAY-05", "FD-PAY-06",
    "FD-PAY-07", "FD-PAY-08", "FD-PAY-09", "FD-PER-01", "FD-PER-02", "FD-PRD-09", "FD-PRD-10", "FD-PRD-11",
    "FD-PRD-12", "FD-PRD-13", "FD-PRD-14", "FD-REF-04", "FD-SLA-01",
  ],
  2: [
    "DP-13", "DP-9", "FD-CAP-02", "FD-CON-01", "FD-CON-02", "FD-CON-03", "FD-CON-04", "FD-CON-06", "FD-CON-08",
    "FD-DOC-01", "FD-IDN-02", "FD-IDN-03", "FD-IDN-06", "FD-JRN-03", "FD-KYC-05", "FD-LIF-01", "FD-LIF-02",
    "FD-MOD-04", "FD-MOD-07", "FD-MOD-08", "FD-MOD-09", "FD-PAY-01", "FD-PAY-05", "FD-PAY-06", "FD-PAY-07",
    "FD-PAY-08", "FD-PAY-09", "FD-PRD-09", "FD-PRD-10", "FD-PRD-11", "FD-PRD-12", "FD-PRD-13", "FD-PRD-14",
    "FD-REF-04", "FD-SLA-01",
  ],
  3: [
    "DP-13", "DP-9", "FD-CAP-04", "FD-DOC-01", "FD-DOC-05", "FD-IDN-02", "FD-IDN-03", "FD-IDN-06", "FD-LIF-01",
    "FD-LIF-02", "FD-LIF-03", "FD-LIF-06", "FD-LIF-07", "FD-LIF-08", "FD-LIF-09", "FD-LIF-10", "FD-MOD-04",
    "FD-MOD-07", "FD-MOD-08", "FD-MOD-09", "FD-MOD-10", "FD-MOD-11", "FD-PAY-04", "FD-PRD-09", "FD-PRD-10",
    "FD-PRD-11", "FD-PRD-12", "FD-PRD-13", "FD-PRD-14", "FD-SLA-01", "FD-SRV-02",
  ],
  4: [
    "FD-CAP-04", "FD-DOC-05", "FD-LIF-01", "FD-LIF-02", "FD-LIF-03", "FD-LIF-06", "FD-LIF-07", "FD-LIF-08",
    "FD-LIF-09", "FD-LIF-10", "FD-MOD-09", "FD-MOD-10", "FD-MOD-11", "FD-PAY-04", "FD-SLA-01", "FD-SRV-02",
  ],
  5: [
    "DP-7", "FD-CAP-02", "FD-CAP-04", "FD-DOC-05", "FD-LIF-01", "FD-LIF-02", "FD-LIF-03", "FD-LIF-06", "FD-LIF-07",
    "FD-LIF-08", "FD-LIF-09", "FD-LIF-10", "FD-MOD-05", "FD-MOD-09", "FD-MOD-10", "FD-MOD-11", "FD-MOD-12",
    "FD-PAY-04", "FD-SRV-01", "FD-SRV-02",
  ],
  6: [
    "DP-13", "DP-7", "DP-9", "FD-IDN-02", "FD-IDN-06", "FD-JRN-02", "FD-MOD-08", "FD-PRD-09", "FD-PRD-10",
    "FD-PRD-11", "FD-PRD-12", "FD-PRD-13", "FD-PRD-14",
  ],
  7: [
    "DP-7", "FD-IDN-06", "FD-JRN-02", "FD-KYC-01", "FD-KYC-02", "FD-KYC-03", "FD-KYC-04", "FD-KYC-06", "FD-KYC-08",
    "FD-MOD-07", "FD-MOD-08", "FD-PRD-13",
  ],
  8: [
    "DP-7", "FD-ERR-05", "FD-IDN-06", "FD-KYC-07", "FD-KYC-09", "FD-MOD-01", "FD-MOD-02", "FD-PER-01", "FD-PER-02",
    "FD-STA-01",
  ],
  9: ["FD-IDN-06", "FD-KYC-01", "FD-KYC-02", "FD-KYC-03", "FD-KYC-04", "FD-KYC-06", "FD-KYC-07", "FD-KYC-08"],
  10: [
    "DP-13", "DP-7", "FD-IDN-06", "FD-JRN-02", "FD-MOD-08", "FD-PAY-01", "FD-PAY-05", "FD-PAY-06", "FD-PAY-07",
    "FD-PAY-08", "FD-PAY-09", "FD-REF-04",
  ],
  11: [
    "DP-7", "FD-ERR-01", "FD-ERR-04", "FD-ERR-05", "FD-PAY-05", "FD-PAY-08", "FD-PAY-09", "FD-REF-01", "FD-REF-02",
    "FD-REF-03", "FD-REF-04", "FD-STA-01", "FD-STA-02",
  ],
  12: ["FD-DOC-01", "FD-LIF-01", "FD-LIF-02", "FD-MOD-04", "FD-MOD-09", "FD-SLA-01"],
  13: [
    "FD-CAP-04", "FD-DOC-05", "FD-LIF-03", "FD-LIF-06", "FD-LIF-07", "FD-LIF-08", "FD-LIF-09", "FD-LIF-10",
    "FD-MOD-11", "FD-SLA-01", "FD-SRV-02",
  ],
  14: [
    "FD-CAP-04", "FD-DOC-05", "FD-LIF-03", "FD-LIF-06", "FD-LIF-07", "FD-LIF-08", "FD-LIF-09", "FD-LIF-10",
    "FD-MOD-11", "FD-SLA-01", "FD-SRV-02",
  ],
  15: [],
  16: [
    "DP-9", "FD-IDN-06", "FD-KYC-07", "FD-KYC-09", "FD-MOD-01", "FD-MOD-02", "FD-PER-01", "FD-PER-02", "FD-PRD-09",
    "FD-PRD-10", "FD-PRD-11", "FD-PRD-12", "FD-PRD-13", "FD-PRD-14",
  ],
  17: [],
  18: [],
  19: ["FD-CAP-02", "FD-CON-03", "FD-IDN-06", "FD-JRN-03", "FD-KYC-05"],
  20: ["DP-13", "FD-IDN-02", "FD-IDN-06", "FD-PRD-10", "FD-PRD-11", "FD-PRD-12"],
  21: ["FD-IDN-06", "FD-JRN-00", "FD-MOD-03", "FD-MOD-04"],
  22: [
    "FD-DOC-01", "FD-IDN-06", "FD-JRN-00", "FD-LIF-01", "FD-LIF-02", "FD-MOD-03", "FD-MOD-04", "FD-MOD-09",
    "FD-SLA-01",
  ],
  23: ["FD-IDN-06", "FD-JRN-00", "FD-MOD-03", "FD-MOD-04"],
  24: ["FD-IDN-06", "FD-JRN-00", "FD-MOD-03", "FD-MOD-04"],
  25: ["DP-7", "FD-CAP-02", "FD-CAP-04", "FD-LIF-10", "FD-MOD-12", "FD-SRV-01", "FD-SRV-02"],
  26: [
    "DP-7", "FD-CAP-02", "FD-CAP-04", "FD-DOC-05", "FD-LIF-01", "FD-LIF-02", "FD-LIF-03", "FD-LIF-06", "FD-LIF-07",
    "FD-LIF-08", "FD-LIF-09", "FD-LIF-10", "FD-MOD-05", "FD-MOD-09", "FD-MOD-10", "FD-MOD-11", "FD-MOD-12",
    "FD-PAY-04", "FD-SRV-01", "FD-SRV-02",
  ],
  27: ["DP-7", "FD-CAP-02", "FD-CAP-04", "FD-LIF-09", "FD-LIF-10", "FD-MOD-05", "FD-MOD-12", "FD-SRV-01", "FD-SRV-02"],
  28: ["DP-7", "FD-CAP-02", "FD-CAP-04", "FD-LIF-09", "FD-LIF-10", "FD-MOD-05", "FD-MOD-12", "FD-SRV-01", "FD-SRV-02"],
  29: ["DP-7", "FD-CAP-02", "FD-CAP-04", "FD-LIF-09", "FD-LIF-10", "FD-MOD-05", "FD-MOD-12", "FD-SRV-01", "FD-SRV-02"],
  30: ["DP-7", "FD-CAP-02", "FD-CAP-04", "FD-LIF-09", "FD-LIF-10", "FD-MOD-05", "FD-MOD-12", "FD-SRV-01", "FD-SRV-02"],
  31: ["DP-7", "FD-CAP-02", "FD-CAP-04", "FD-LIF-10", "FD-MOD-12", "FD-SRV-01", "FD-SRV-02"],
  32: ["DP-7", "FD-CAP-02", "FD-CAP-04", "FD-LIF-10", "FD-MOD-12", "FD-SRV-01", "FD-SRV-02"],
  33: [
    "DP-7", "FD-CAP-02", "FD-CAP-04", "FD-DOC-05", "FD-LIF-01", "FD-LIF-02", "FD-LIF-03", "FD-LIF-06", "FD-LIF-07",
    "FD-LIF-08", "FD-LIF-09", "FD-LIF-10", "FD-MOD-09", "FD-MOD-10", "FD-MOD-11", "FD-MOD-12", "FD-PAY-04",
    "FD-SRV-01", "FD-SRV-02",
  ],
  34: [
    "DP-13", "DP-7", "DP-9", "FD-IDN-02", "FD-IDN-06", "FD-JRN-02", "FD-MOD-08", "FD-PRD-09", "FD-PRD-10",
    "FD-PRD-11", "FD-PRD-12", "FD-PRD-13", "FD-PRD-14",
  ],
  35: ["DP-13", "FD-IDN-02", "FD-IDN-06", "FD-PRD-10", "FD-PRD-11", "FD-PRD-12"],
  36: [
    "DP-13", "DP-9", "FD-IDN-02", "FD-IDN-06", "FD-PRD-09", "FD-PRD-10", "FD-PRD-11", "FD-PRD-12", "FD-PRD-13",
    "FD-PRD-14",
  ],
  37: ["FD-IDN-06", "FD-KYC-07", "FD-KYC-09", "FD-MOD-01", "FD-MOD-02", "FD-PER-01", "FD-PER-02"],
  38: ["FD-IDN-06", "FD-KYC-01", "FD-KYC-02", "FD-KYC-03", "FD-KYC-04", "FD-KYC-06", "FD-KYC-07", "FD-KYC-08"],
  39: ["FD-IDN-06", "FD-KYC-07", "FD-KYC-09", "FD-MOD-01", "FD-MOD-02", "FD-PER-01", "FD-PER-02"],
  40: ["FD-IDN-06", "FD-JRN-00", "FD-MOD-03", "FD-MOD-04"],
  41: [
    "FD-IDN-06", "FD-JRN-00", "FD-KYC-07", "FD-KYC-09", "FD-MOD-01", "FD-MOD-02", "FD-MOD-03", "FD-MOD-04",
    "FD-PER-01", "FD-PER-02",
  ],
  42: ["DP-7", "FD-CAP-02", "FD-CAP-04", "FD-LIF-10", "FD-MOD-12", "FD-SRV-01", "FD-SRV-02"],
  43: ["DP-7", "FD-CAP-02", "FD-CAP-04", "FD-LIF-09", "FD-LIF-10", "FD-MOD-05", "FD-MOD-12", "FD-SRV-01", "FD-SRV-02"],
  44: [
    "DP-7", "FD-CAP-02", "FD-CAP-04", "FD-DOC-05", "FD-LIF-03", "FD-LIF-06", "FD-LIF-07", "FD-LIF-08", "FD-LIF-09",
    "FD-LIF-10", "FD-MOD-11", "FD-MOD-12", "FD-SRV-01", "FD-SRV-02",
  ],
  45: ["FD-CAP-04", "FD-LIF-09", "FD-LIF-10", "FD-MOD-05", "FD-SRV-01", "FD-SRV-02"],
  46: [],
  47: [],
  48: [],
  49: [],
  50: [],
  51: [],
  52: ["FD-LIF-01", "FD-LIF-02", "FD-MOD-09", "FD-MOD-10", "FD-PAY-04"],
  53: [],
  54: ["DP-9", "FD-PRD-09", "FD-PRD-10", "FD-PRD-11", "FD-PRD-12", "FD-PRD-13", "FD-PRD-14"],
  55: [],
  56: [],
  57: ["FD-GRV-01", "FD-GRV-02", "FD-GRV-03", "FD-GRV-04", "FD-GRV-05", "FD-GRV-06", "FD-MOD-14"],
  58: ["DP-14", "DP-7", "FD-OBS-01", "FD-SLA-01", "FD-STA-02"],
  59: [
    "DP-7", "FD-CAP-02", "FD-CON-03", "FD-ERR-05", "FD-IDN-06", "FD-JRN-03", "FD-KYC-01", "FD-KYC-02", "FD-KYC-03",
    "FD-KYC-04", "FD-KYC-05", "FD-KYC-06", "FD-KYC-07", "FD-KYC-08", "FD-STA-01",
  ],
  60: ["FD-DOC-01", "FD-DOC-02", "FD-MOD-13"],
  101: [
    "DP-7", "FD-ERR-01", "FD-ERR-04", "FD-ERR-05", "FD-IDN-06", "FD-JRN-04", "FD-PAY-05", "FD-PAY-08", "FD-PAY-09",
    "FD-REF-01", "FD-REF-02", "FD-REF-03", "FD-REF-04", "FD-STA-01", "FD-STA-02",
  ],
  102: ["FD-CON-05", "FD-CON-07"],
  103: [
    "DP-7", "DP-9", "FD-CAP-02", "FD-CON-03", "FD-JRN-02", "FD-JRN-03", "FD-KYC-01", "FD-KYC-05", "FD-KYC-06",
    "FD-MOD-08", "FD-PRD-09", "FD-PRD-10", "FD-PRD-11", "FD-PRD-12", "FD-PRD-13", "FD-PRD-14",
  ],
};

function freeze<T extends object>(value: T): T {
  for (const v of Object.values(value)) if (typeof v === "object" && v !== null) freeze(v);
  return Object.freeze(value);
}

/** testing.md's 60 scenarios, with the requirement IDs of the vendored 0.1.4 spec. */
export const SCENARIOS: readonly Scenario[] = freeze(
  DEFINITIONS.map((d) => ({ ...d, requirementIds: [...(PINNED_REQUIREMENT_IDS[d.n] ?? [])] })),
);

/** The workbench's own scenarios (101 onward), with the requirement IDs of the vendored 0.1.4 spec. */
export const WORKBENCH_SCENARIOS: readonly Scenario[] = freeze(
  ADDITIONS.map((d) => ({ ...d, requirementIds: [...(PINNED_REQUIREMENT_IDS[d.n] ?? [])] })),
);

export class CertificationError extends Error {
  override name = "CertificationError";
}

/** The sorted, distinct requirement IDs of `actions`, a callback answering for its request's. Throws for an unknown action. */
export function scenarioRequirementIds(map: RequirementMap, actions: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const action of actions) {
    if (!map.hasAction(action)) throw new CertificationError(`action ${action} is not in the spec`);
    for (const id of map.requirementsFor(action, { inheritFromRequest: true })) ids.add(id);
  }
  return [...ids].sort();
}

/** A participant's capability declaration: its Registry profile (`Participant`), or the parts of it that scope certification. */
export interface CapabilityDeclaration {
  /** `Participant.actionGroups`. Absent or empty: BOOKING only. */
  actionGroups?: readonly string[];
  /** `Participant.capabilities` (`ParticipantCapabilities`). */
  capabilities?: {
    servicingActionsSupported?: readonly string[];
    etbCheckSupported?: boolean;
    webhooksSupported?: readonly string[];
    [key: string]: unknown;
  };
  /** `Participant.regulatoryLicence`, for an issuer. */
  regulatoryLicence?: { licenceType?: string; [key: string]: unknown };
  [key: string]: unknown;
}

export interface CertificationPlanOptions {
  /**
   * The flow ids the deployment actually has (its flows/index.yaml). A scenario whose flow is
   * missing is not runnable, and its flow is listed in `missingFlows`. Default: every flow the
   * catalogue names exists.
   */
  availableFlows?: readonly string[];
}

export interface CertificationGap {
  requirementId: string;
  /** The in-scope actions that cite it. */
  actions: string[];
  /** In-scope scenarios that cite it but are not run (what would close the gap). */
  scenarios: number[];
}

export interface CertificationPlan {
  role: CertificationRole;
  /** The action groups in scope: the declaration's, or BOOKING when it declares none. */
  actionGroups: string[];
  /** Every action the role takes part in (as caller or callee) within those groups, sorted. */
  actions: string[];
  /** Every requirement ID those actions cite (callbacks answer for their requests'), sorted. */
  requirementIds: string[];
  /** The flows to run, sorted. */
  flows: string[];
  /** Flows a runnable scenario needs that `availableFlows` lacks. */
  missingFlows: string[];
  /** In-scope scenarios, by number. */
  scenarios: number[];
  /** In-scope scenarios the flows run. */
  runnable: number[];
  /** In-scope scenarios checked at the edge on every message (they carry no requirement IDs). */
  edge: number[];
  /** In-scope scenarios nothing runs yet, with why. */
  notRun: { n: number; coverage: ScenarioCoverage; dependsOn?: SpecDependency[]; missingFlows?: string[] }[];
  outOfScope: { n: number; reason: string }[];
  /** In-scope requirement IDs some runnable scenario covers. */
  covered: string[];
  /** In-scope requirement IDs no runnable flow covers. Non-empty: no certificate. */
  gaps: string[];
  gapDetails: CertificationGap[];
  /** Ways the declaration contradicts itself or the spec. Non-empty: no certificate. */
  declarationProblems: string[];
  /** True only with no gaps, no missing flows, no declaration problems and something to run. */
  certifiable: boolean;
  /** Why `certifiable` is false. */
  blockers: string[];
}

export interface ScenarioCatalogue {
  /** testing.md's 60 scenarios, then the workbench's own (101 onward), with requirement IDs derived from this spec. */
  readonly scenarios: readonly Scenario[];
  readonly requirements: RequirementMap;
  /** The spec's `x-fd-action-groups`. */
  readonly actionGroups: readonly string[];
  scenario(n: number): Scenario;
  /** The scenarios citing a requirement ID. */
  scenariosFor(requirementId: string): Scenario[];
  /** The action group of an action (a callback has its request's), or undefined. */
  actionGroupOf(action: string): string | undefined;
  certificationPlan(role: CertificationRole, declaration?: CapabilityDeclaration, opts?: CertificationPlanOptions): CertificationPlan;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** `x-fd-action-groups.values`, else the ActionGroup schema's enum. */
function specActionGroups(doc: SpecDocument): string[] {
  const top = doc["x-fd-action-groups"];
  if (isRecord(top) && Array.isArray(top.values)) return stringList(top.values);
  const schema = isRecord(doc.components) && isRecord(doc.components.schemas) ? doc.components.schemas.ActionGroup : undefined;
  if (isRecord(schema)) return stringList(schema.enum);
  throw new CertificationError("the spec declares no action groups (x-fd-action-groups)");
}

function specEnum(doc: SpecDocument, schemaName: string): { values: string[]; reserved: string[] } {
  const schema = isRecord(doc.components) && isRecord(doc.components.schemas) ? doc.components.schemas[schemaName] : undefined;
  if (!isRecord(schema)) return { values: [], reserved: [] };
  return { values: stringList(schema.enum), reserved: stringList(schema["x-fd-reserved-values"]) };
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

/**
 * Binds the catalogue to a spec (YAML/JSON text or object): derives every scenario's
 * requirement IDs from its requirement map, and checks that every action the catalogue names
 * is in it. Throws `CertificationError` when one is not.
 */
export function loadScenarioCatalogue(spec: string | SpecDocument): ScenarioCatalogue {
  const doc = parseSpec(spec);
  const requirements = requirementMapFromSpec(doc);
  const routes: FdRoute[] = deriveRouteTable(doc).routes;
  const actionGroups = specActionGroups(doc);
  const servicingTypes = specEnum(doc, "ServicingRequestType");

  const groupOf = new Map<string, string>();
  for (const operation of specOperations(doc)) {
    const action = actionOf(operation);
    if (action === undefined) continue;
    const own = operation.op["x-fd-action-group"];
    const parentGroup = operation.parent ? operation.parent.op["x-fd-action-group"] : undefined;
    const group = typeof own === "string" ? own : typeof parentGroup === "string" ? parentGroup : undefined;
    if (group !== undefined) groupOf.set(action, group);
  }

  const problems: string[] = [];
  const definitions = [...DEFINITIONS, ...ADDITIONS];
  for (const d of definitions) {
    for (const action of d.actions) if (!requirements.hasAction(action)) problems.push(`scenario ${d.n}: action ${action} is not in the spec`);
    for (const type of d.scope?.servicingActions ?? []) {
      if (servicingTypes.values.length > 0 && !servicingTypes.values.includes(type)) problems.push(`scenario ${d.n}: servicing action ${type} is not a ServicingRequestType`);
    }
  }
  if (problems.length > 0) throw new CertificationError(`the scenario catalogue does not match the spec:\n  - ${problems.join("\n  - ")}`);

  const scenarios: readonly Scenario[] = freeze(definitions.map((d) => ({ ...structuredClone(d), requirementIds: scenarioRequirementIds(requirements, d.actions) })));
  const byNumber = new Map(scenarios.map((s) => [s.n, s] as const));

  function certificationPlan(role: CertificationRole, declaration?: CapabilityDeclaration, opts?: CertificationPlanOptions): CertificationPlan {
    if (!(CERTIFICATION_ROLES as readonly string[]).includes(role)) throw new CertificationError(`role ${String(role)} is not one of ${CERTIFICATION_ROLES.join(", ")}`);
    const declaredGroups = stringList(declaration?.actionGroups);
    const unknownGroups = declaredGroups.filter((g) => !actionGroups.includes(g));
    if (unknownGroups.length > 0) throw new CertificationError(`unknown action group(s) ${unknownGroups.join(", ")}; the spec's are ${actionGroups.join(", ")}`);
    const groups = declaredGroups.length > 0 ? sortedUnique(declaredGroups) : ["BOOKING"];
    const caps = declaration?.capabilities;
    const servicingDeclared = stringList(caps?.servicingActionsSupported);
    const unknownTypes = servicingTypes.values.length > 0 ? servicingDeclared.filter((t) => !servicingTypes.values.includes(t)) : [];
    if (unknownTypes.length > 0) throw new CertificationError(`unknown servicing action(s) ${unknownTypes.join(", ")}`);

    // An action with no action group is kept in scope: what cannot be placed is not left out.
    const inGroups = (action: string) => {
      const group = groupOf.get(action);
      return group === undefined || groups.includes(group);
    };
    const actions = sortedUnique(routes.filter((r) => (r.caller === role || r.callee === role) && inGroups(r.action)).map((r) => r.action));
    const actionSet = new Set(actions);
    const requirementIds = scenarioRequirementIds(requirements, actions);
    const inScopeIds = new Set(requirementIds);

    const outOfScope: CertificationPlan["outOfScope"] = [];
    const inScope: Scenario[] = [];
    for (const s of scenarios) {
      const reason = outOfScopeReason(s, role, actionSet, declaration, servicingDeclared);
      if (reason === undefined) inScope.push(s);
      else outOfScope.push({ n: s.n, reason });
    }

    const available = opts?.availableFlows ? new Set(opts.availableFlows) : undefined;
    const runnable: Scenario[] = [];
    const notRun: CertificationPlan["notRun"] = [];
    const missingFlows = new Set<string>();
    for (const s of inScope) {
      if (s.coverage === "edge") continue;
      if (s.coverage === "flow") {
        const missing = available ? s.flows.filter((f) => !available.has(f)) : [];
        if (missing.length === 0) {
          runnable.push(s);
          continue;
        }
        for (const f of missing) missingFlows.add(f);
        notRun.push({ n: s.n, coverage: s.coverage, missingFlows: missing });
        continue;
      }
      notRun.push(s.dependsOn ? { n: s.n, coverage: s.coverage, dependsOn: [...s.dependsOn] } : { n: s.n, coverage: s.coverage });
    }

    const covered = sortedUnique(runnable.flatMap((s) => s.requirementIds).filter((id) => inScopeIds.has(id)));
    const coveredSet = new Set(covered);
    const gaps = requirementIds.filter((id) => !coveredSet.has(id));
    const gapDetails = gaps.map((id) => ({
      requirementId: id,
      actions: actions.filter((a) => requirements.requirementsFor(a, { inheritFromRequest: true }).includes(id)),
      scenarios: inScope.filter((s) => !runnable.includes(s) && s.requirementIds.includes(id)).map((s) => s.n),
    }));

    const declarationProblems = declarationProblemsOf(role, groups, declaration, servicingDeclared, servicingTypes.reserved, routes, groupOf);
    const flows = sortedUnique(runnable.flatMap((s) => s.flows));
    const blockers: string[] = [];
    if (requirementIds.length === 0) blockers.push(`no requirement is in scope for ${role} with action groups ${groups.join(", ")}: nothing to certify`);
    if (flows.length === 0) blockers.push("no flow to run");
    if (gaps.length > 0) blockers.push(`${gaps.length} in-scope requirement(s) no runnable flow covers: ${gaps.join(", ")}`);
    if (missingFlows.size > 0) blockers.push(`flow(s) not available: ${[...missingFlows].sort().join(", ")}`);
    for (const p of declarationProblems) blockers.push(`declaration: ${p}`);

    return {
      role,
      actionGroups: groups,
      actions,
      requirementIds,
      flows,
      missingFlows: [...missingFlows].sort(),
      scenarios: inScope.map((s) => s.n),
      runnable: runnable.map((s) => s.n),
      edge: inScope.filter((s) => s.coverage === "edge").map((s) => s.n),
      notRun,
      outOfScope,
      covered,
      gaps,
      gapDetails,
      declarationProblems,
      certifiable: blockers.length === 0,
      blockers,
    };
  }

  return {
    scenarios,
    requirements,
    actionGroups,
    scenario(n) {
      const s = byNumber.get(n);
      if (!s) throw new CertificationError(`no scenario ${n}`);
      return s;
    },
    scenariosFor: (id) => scenarios.filter((s) => s.requirementIds.includes(id)),
    actionGroupOf: (action) => groupOf.get(action),
    certificationPlan,
  };
}

function outOfScopeReason(
  s: Scenario,
  role: CertificationRole,
  actions: ReadonlySet<string>,
  declaration: CapabilityDeclaration | undefined,
  servicingDeclared: readonly string[],
): string | undefined {
  if (!s.roles.includes(role)) return `judges ${s.roles.join(" and ")}, not ${role}`;
  if (s.actions.length > 0 && !s.actions.some((a) => actions.has(a))) return `none of its actions (${s.actions.join(", ")}) is in a declared action group ${role} takes part in`;
  const scope = s.scope;
  if (scope?.servicingActions && !scope.servicingActions.some((t) => servicingDeclared.includes(t))) {
    return `needs servicing action ${scope.servicingActions.join(" or ")}, which is not declared`;
  }
  if (role === "DEPOSIT_ISSUER" && scope?.etbCheckSupported && declaration?.capabilities?.etbCheckSupported !== true) {
    return "needs etbCheckSupported, which is not declared";
  }
  const licence = declaration?.regulatoryLicence?.licenceType;
  if (role === "DEPOSIT_ISSUER" && scope?.licenceTypes && typeof licence === "string" && !(scope.licenceTypes as readonly string[]).includes(licence)) {
    return `applies only to licence type ${scope.licenceTypes.join(" or ")}, not ${licence}`;
  }
  return undefined;
}

function declarationProblemsOf(
  role: CertificationRole,
  groups: readonly string[],
  declaration: CapabilityDeclaration | undefined,
  servicingDeclared: readonly string[],
  reservedServicing: readonly string[],
  routes: readonly FdRoute[],
  groupOf: ReadonlyMap<string, string>,
): string[] {
  const p: string[] = [];
  if (groups.includes("SERVICING") && servicingDeclared.length === 0) {
    p.push("SERVICING is declared, but capabilities.servicingActionsSupported lists no servicing action");
  }
  if (servicingDeclared.length > 0 && !groups.includes("SERVICING")) {
    p.push("capabilities.servicingActionsSupported is declared without the SERVICING action group");
  }
  const reserved = servicingDeclared.filter((t) => reservedServicing.includes(t));
  if (reserved.length > 0) p.push(`servicingActionsSupported declares reserved value(s) ${reserved.join(", ")}`);
  const webhooks = declaration?.capabilities?.webhooksSupported;
  if (Array.isArray(webhooks)) {
    // Declaring a group obliges the participant to implement every webhook in it addressed to it.
    const owed = routes.filter((r) => r.kind === "webhook" && r.callee === role && groups.includes(groupOf.get(r.action) ?? "")).map((r) => r.action);
    const missing = owed.filter((w) => !webhooks.includes(w)).sort();
    if (missing.length > 0) p.push(`webhooksSupported omits ${missing.join(", ")}, which its declared action groups oblige it to receive`);
  }
  return p;
}
