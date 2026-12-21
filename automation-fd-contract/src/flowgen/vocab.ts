/**
 * The FD 0.1.4 vocabulary flowgen uses, with human labels. Which values are reserved (named but
 * not usable in this release) is read from the spec's `x-fd-reserved-values`, never hard-coded.
 */
import { isRecord } from "../json.js";
import type { SpecDocument } from "../spec.js";

/** The action groups a participant can declare (`x-fd-action-group`). */
export const ACTION_GROUPS = ["DISCOVERY", "BOOKING", "SERVICING", "DOCUMENTS", "GRIEVANCE"] as const;

/** Webhooks each action group makes mandatory, and who must send them. */
export const GROUP_WEBHOOKS: Record<string, string[]> = {
  BOOKING: ["on_kyc_status", "on_action_required", "on_application_state_change", "on_payment_status", "on_refund_status", "on_deposit_booked"],
  SERVICING: ["on_lifecycle_event"],
  GRIEVANCE: ["on_sla_escalation"],
};

/** Servicing types that move money: they get a preview and a payout event. */
export const MONEY_SERVICING = new Set(["PREMATURE_FULL_WITHDRAWAL", "PARTIAL_WITHDRAWAL"]);

/** Every servicing type FD 0.1.4 names; some are reserved, which the spec says, not this list. */
export const SERVICING_TYPES = [
  "MATURITY_INSTRUCTION_UPDATE",
  "NOMINEE_UPDATE",
  "PAYOUT_ACCOUNT_CHANGE",
  "PREMATURE_FULL_WITHDRAWAL",
  "DOCUMENT_REQUEST",
  "TAX_DECLARATION_SUBMIT",
  "PARTIAL_WITHDRAWAL",
  "CLAIM_INITIATE",
  "LIEN_MARK",
  "LIEN_RELEASE",
  "LOAN_AGAINST_DEPOSIT",
  "RE_KYC",
] as const;

/** `SchemeCapabilities.nomination.modesSupported` values. */
export const NOMINATION_MODES = ["SIMULTANEOUS", "SUCCESSIVE"] as const;

/** Reasons an eligibility check comes back BLOCKED. */
export const ELIGIBILITY_BLOCK_REASONS = ["RELATIONSHIP_FROZEN", "RELATIONSHIP_DORMANT", "CHANNEL_NOT_PERMITTED"] as const;

const LABELS: Record<string, string> = {
  DISCOVERY: "Discovery",
  BOOKING: "Booking",
  SERVICING: "Servicing",
  DOCUMENTS: "Documents",
  GRIEVANCE: "Grievance",
  ISSUER_HOSTED: "Issuer hosted",
  CKYC_LOOKUP: "CKYC lookup",
  EXISTING_RELATIONSHIP: "Existing relationship",
  NETWORK_KYC_PROVIDER: "Network KYC provider",
  AA_MEDIATED: "AA mediated",
  UPI: "UPI",
  IMPS: "IMPS",
  NET_BANKING: "Net banking",
  BEFORE_FUNDING: "Before funding",
  AFTER_FUNDING: "After funding",
  EITHER: "Either",
  NOT_REQUIRED: "Not required",
  AUTO_RENEW_PRINCIPAL: "Renew principal",
  AUTO_RENEW_PRINCIPAL_AND_INTEREST: "Renew principal + interest",
  CREDIT_TO_LINKED_ACCOUNT: "Credit to account",
  CUMULATIVE: "Cumulative",
  MONTHLY: "Monthly",
  QUARTERLY: "Quarterly",
  HALF_YEARLY: "Half-yearly",
  ANNUAL: "Annual",
  MATURITY_INSTRUCTION_UPDATE: "Maturity instruction update",
  NOMINEE_UPDATE: "Nominee update",
  PAYOUT_ACCOUNT_CHANGE: "Payout account change",
  PREMATURE_FULL_WITHDRAWAL: "Premature withdrawal",
  DOCUMENT_REQUEST: "Document request",
  TAX_DECLARATION_SUBMIT: "Tax declaration",
  PARTIAL_WITHDRAWAL: "Partial withdrawal",
  INDIVIDUAL_RESIDENT: "Resident individual",
  INDIVIDUAL_NRI: "NRI",
  INDIVIDUAL_MINOR: "Minor",
  SIMULTANEOUS: "Simultaneous",
  SUCCESSIVE: "Successive",
  RELATIONSHIP_FROZEN: "Relationship frozen",
  RELATIONSHIP_DORMANT: "Relationship dormant",
  CHANNEL_NOT_PERMITTED: "Channel not permitted",
};

/** The human label of an enum value; the value itself when it has none. */
export const label = (value: string): string => LABELS[value] ?? value;

/** Every value the spec marks `x-fd-reserved-values`, from every schema that marks any. */
export function reservedValues(spec: SpecDocument): Set<string> {
  const out = new Set<string>();
  const walk = (node: unknown, depth: number): void => {
    // A guard only: the spec is a tree, but a malformed one should not recurse without end.
    if (depth > 64) return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    const r = node["x-fd-reserved-values"];
    if (Array.isArray(r)) for (const v of r) if (typeof v === "string") out.add(v);
    // Examples are sample data, not schema: a reserved marker could only appear there by accident.
    for (const [k, v] of Object.entries(node)) if (k !== "examples" && k !== "example") walk(v, depth + 1);
  };
  walk(spec.components, 0);
  return out;
}

/** A tenure as words: `{duration: 7, unit: "DAY"}` → "7 days". */
export function tenureText(t: unknown): string {
  if (!isRecord(t) || typeof t.duration !== "number") return "";
  const unit = String(t.unit ?? "").toLowerCase();
  return `${t.duration} ${unit}${t.duration > 1 ? "s" : ""}`;
}

/** A vkycWindow in business days: PnBD, PnD (calendar), PTnH, PnW (5 business days a week). */
export function businessDays(v: string): { n: number; calendar?: boolean } | null {
  let m: RegExpExecArray | null;
  if ((m = /^P(\d+)BD$/.exec(v))) return { n: Number(m[1]) };
  // Calendar days and hours count as business days up to 2 days; beyond that `calendar` marks
  // the window as one the guide's 2-business-day cap can't be checked against exactly.
  if ((m = /^P(\d+)D$/.exec(v))) return { n: Number(m[1]), calendar: Number(m[1]) > 2 };
  if ((m = /^PT(\d+)H$/.exec(v))) return { n: Number(m[1]) / 24, calendar: Number(m[1]) > 48 };
  if ((m = /^P(\d+)W$/.exec(v))) return { n: Number(m[1]) * 5 };
  return null;
}

/** An ISO 8601 date-time with a timezone offset (or Z); a bare local time is refused. */
export const isTimestamp = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v);

/** The string entries of a declared list; anything else (missing, not a list) is an empty list. */
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
