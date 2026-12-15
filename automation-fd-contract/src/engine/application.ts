/**
 * The issuer's application record: the snapshot it emits, the state table (obliged party and
 * window per state), the version bump, and masking. Shared by the issuer role and the judge.
 */
import { isRecord } from "../json.js";
import type { ApplicationRecord } from "../state.js";
import type { Kit } from "./kit.js";
import { addDuration, istTimestamp } from "./time.js";
import type { Json } from "./types.js";

/** Obliged party and window per `ApplicationState` (ApplicationState; deposit-journey.md). `quote`: the quote's validTill. */
export const STATE_OBLIGATIONS: Record<string, { party?: string; window?: string }> = {
  DRAFT: { party: "N-01 INVESTOR_APP", window: "quote" },
  QUOTED: { party: "A-01 investor", window: "quote" },
  ELIGIBILITY_PENDING: { party: "N-02 DEPOSIT_ISSUER", window: "PT30S" },
  PARTY_PENDING: { party: "A-01 investor", window: "PT24H" },
  CONSENT_PENDING: { party: "A-01 investor", window: "PT24H" },
  KYC_PENDING: { party: "A-01 investor", window: "PT48H" },
  KYC_COMPLETE: { party: "N-01 INVESTOR_APP" },
  ACTION_REQUIRED: { party: "A-01 investor", window: "PT24H" },
  FUNDING_PENDING: { party: "A-01 investor", window: "quote" },
  FUNDED: { party: "N-02 DEPOSIT_ISSUER", window: "PT24H" },
  VERIFICATION_PENDING: { party: "A-01 investor", window: "PT48H" },
  QUOTE_EXPIRED: { party: "N-01 INVESTOR_APP" },
  REFUND_PENDING: { party: "N-02 DEPOSIT_ISSUER", window: "PT48H" },
  BOOKED: {},
  REJECTED: {},
  CANCELLED: {},
  REFUNDED: {},
  ABANDONED: {},
};

export const TERMINAL_STATES = ["BOOKED", "REJECTED", "CANCELLED", "REFUNDED", "ABANDONED"];

/** States in which the investor app may send each version-guarded action (DP-4). */
export const PERMITTED_STATES: Record<string, string[]> = {
  eligibility_check: ["QUOTED", "ELIGIBILITY_PENDING", "CONSENT_PENDING"],
  party_submit: ["QUOTED", "CONSENT_PENDING", "PARTY_PENDING", "KYC_PENDING", "ACTION_REQUIRED"],
  kyc_initiate: ["PARTY_PENDING", "KYC_PENDING", "ACTION_REQUIRED", "FUNDED", "VERIFICATION_PENDING"],
  kyc_assertion_submit: ["PARTY_PENDING", "KYC_PENDING", "ACTION_REQUIRED"],
  account_link: ["QUOTED", "ELIGIBILITY_PENDING", "CONSENT_PENDING", "PARTY_PENDING", "KYC_PENDING", "KYC_COMPLETE", "ACTION_REQUIRED"],
  nominee_register: ["QUOTED", "ELIGIBILITY_PENDING", "CONSENT_PENDING", "PARTY_PENDING", "KYC_PENDING", "KYC_COMPLETE", "ACTION_REQUIRED", "FUNDING_PENDING"],
  application_confirm: ["KYC_COMPLETE"],
  payment_instruct: ["FUNDING_PENDING"],
  payment_report: ["FUNDING_PENDING", "FUNDED", "VERIFICATION_PENDING"],
  application_cancel: [
    "DRAFT",
    "QUOTED",
    "ELIGIBILITY_PENDING",
    "CONSENT_PENDING",
    "PARTY_PENDING",
    "KYC_PENDING",
    "KYC_COMPLETE",
    "ACTION_REQUIRED",
    "FUNDING_PENDING",
    "QUOTE_EXPIRED",
    // Funds realised, deposit not yet booked: cancelling moves the application to REFUND_PENDING.
    "FUNDED",
    "VERIFICATION_PENDING",
  ],
};

/** States in which the investor's money has reached the issuer but no deposit exists yet. */
export const FUNDED_STATES = ["FUNDED", "VERIFICATION_PENDING"];

/**
 * Business days to the refund's `slaDeadline`, by `RefundTrigger` (`on_refund_status`): T+2 for
 * an investor's cancellation within the permitted window, T+1 for every other trigger.
 */
export function refundSlaDays(trigger: unknown): number {
  return trigger === "INVESTOR_CANCELLATION" ? 2 : 1;
}

/** `RefundState`, in the order a refund moves through it. COMPLETED and FAILED are both final. */
export const REFUND_STATE_RANK: Record<string, number> = { PENDING: 0, INITIATED: 1, IN_PROGRESS: 2, COMPLETED: 3, FAILED: 3 };

/** What a consequence disclosed at capture (`Consent.withdrawalConsequences`) obliges the withdrawal outcome to be. */
export const WITHDRAWAL_OUTCOME: Record<string, string> = {
  PROCESSING_STOPS: "PROCESSING_STOPPED",
  DATA_PURGED: "PURGED",
  CANNOT_BE_UNWOUND: "CANNOT_BE_UNWOUND",
  RETAINED_UNDER_OBLIGATION: "RETAINED_UNDER_OBLIGATION",
};

/** The outcomes that need a `regulatoryBasis` (on_consent_withdraw). */
export const OUTCOMES_NEEDING_BASIS = ["RETAINED_UNDER_OBLIGATION", "CANNOT_BE_UNWOUND"];

/**
 * Whether `destination` (as a response carries it, masked) is the account `source` names: the
 * same VPA, or the same account by its last four digits and IFSC.
 */
export function sameAccount(destination: Json, source: Json): boolean {
  if (!isRecord(destination) || !isRecord(source)) return false;
  if (destination.accountDataType !== source.accountDataType) return false;
  if (source.accountDataType === "VPA") return typeof source.vpa === "string" && destination.vpa === source.vpa;
  const last4 = (a: Json): string | undefined =>
    typeof a.accountNumber === "string" ? a.accountNumber.slice(-4) : typeof a.maskedAccountNumber === "string" ? a.maskedAccountNumber.slice(-4) : undefined;
  const ifscAgrees = destination.ifsc === undefined || source.ifsc === undefined || destination.ifsc === source.ifsc;
  return last4(destination) !== undefined && last4(destination) === last4(source) && ifscAgrees;
}

/** `stageStatus` with the entry for `entry.stage` (and party) replaced, or added. */
export function upsertStage(stageStatus: unknown, entry: Json): Json[] {
  const stages: Json[] = Array.isArray(stageStatus) ? structuredClone(stageStatus) : [];
  const at = stages.findIndex((s) => s?.stage === entry.stage && (entry.partyId === undefined || s?.partyId === entry.partyId));
  if (at >= 0) stages[at] = entry;
  else stages.push(entry);
  return stages;
}

/** The obliged party and SLA deadline of a state, written onto a snapshot. */
export function applyObligation(kit: Kit, snapshot: Json, quoteValidTill: string | undefined): Json {
  const out = { ...snapshot };
  delete out.obligedParty;
  delete out.slaDeadline;
  const ob = STATE_OBLIGATIONS[out.state as string] ?? {};
  if (ob.party) out.obligedParty = ob.party;
  if (ob.window === "quote") {
    if (quoteValidTill) out.slaDeadline = quoteValidTill;
  } else if (ob.window) {
    out.slaDeadline = istTimestamp(addDuration(kit.now(), ob.window));
  }
  return out;
}

/**
 * One change to the issuer's record: `changes` merged into the snapshot, the state moved, the
 * version incremented by exactly one (Application.version).
 */
export function bump(kit: Kit, record: ApplicationRecord, changes: Json, state: string | undefined, quoteValidTill: string | undefined): ApplicationRecord {
  const version = record.version + 1;
  const nextState = state ?? record.state;
  const snapshot = applyObligation(kit, { ...(record.snapshot ?? {}), ...changes, state: nextState, version }, quoteValidTill);
  for (const [key, value] of Object.entries(changes)) if (value === undefined) delete snapshot[key];
  return { ...record, version, state: nextState, snapshot, updatedAt: kit.timestamp() };
}

/** `ABCPI1234K` → `XXXXX1234K`: all but the last five characters (last two for a short value). */
export function maskValue(value: string): string {
  const keep = value.length > 6 ? 5 : Math.min(2, value.length);
  return "X".repeat(value.length - keep) + value.slice(value.length - keep);
}

/** An identifier as a response may carry it: `maskedValue`, never `value` (Identifier). */
export function maskIdentifier(identifier: Json): Json {
  if (!isRecord(identifier)) return identifier;
  const { value, ...rest } = identifier as Json;
  if (typeof value === "string" && rest.maskedValue === undefined) return { ...rest, maskedValue: maskValue(value) };
  return rest;
}

/** A party as the issuer returns it: the identifying minimum, identifiers masked. */
export function partyForResponse(party: Json): Json {
  const keep = ["partyId", "role", "entityClass", "residencyStatus", "name", "dateOfBirth", "holdingPattern", "operatorAuthority", "relationshipToHolder", "sequence"];
  const out: Json = {};
  for (const key of keep) if (party[key] !== undefined) out[key] = structuredClone(party[key]);
  if (Array.isArray(party.identifiers) && party.identifiers.length > 0) out.identifiers = party.identifiers.map(maskIdentifier);
  return out;
}

/** An account as a response carries it: account numbers masked (`XXXXXXXX4417`). */
export function maskAccount(account: Json): Json {
  if (!isRecord(account)) return account;
  const out: Json = structuredClone(account);
  if (typeof out.accountNumber === "string") {
    out.maskedAccountNumber = `XXXXXXXX${out.accountNumber.slice(-4)}`;
    delete out.accountNumber;
  }
  return out;
}

/** Every identifier `value` in an object tree, as JSON Pointers (a response must carry none). */
export function identifierValues(node: unknown, ptr = ""): string[] {
  const out: string[] = [];
  if (Array.isArray(node)) node.forEach((n, i) => out.push(...identifierValues(n, `${ptr}/${i}`)));
  else if (isRecord(node)) {
    for (const [key, value] of Object.entries(node)) {
      if (key === "identifiers" && Array.isArray(value)) {
        value.forEach((id, i) => {
          if (isRecord(id) && id.value !== undefined) out.push(`${ptr}/identifiers/${i}/value`);
        });
      } else out.push(...identifierValues(value, `${ptr}/${key}`));
    }
  }
  return out;
}
