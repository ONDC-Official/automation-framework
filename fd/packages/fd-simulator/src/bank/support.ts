/** Helpers, types and fixtures shared by the bank's modules. */
import { readFileSync } from "node:fs";
import type { Identity, Json, JsonObject } from "@ondc-fd/fd-edge";
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import type { CompoundingFrequency, PayoutFrequency, TenureUnit, WithdrawalTerms } from "@ondc-fd/fd-engine";
import { effectiveYield, Ratio } from "@ondc-fd/fd-engine";
import type { Templates } from "@ondc-fd/fd-templates";

export const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
/** A deep copy, typed as the JSON it is (fields copied out of parsed bodies are JSON). */
export const clone = <T = Json>(v: unknown): T => structuredClone(v) as T;
export const money = (r: Ratio): JsonObject => ({ amount: r.toFixed(2), currency: "INR", minorUnits: 2 });
export const amountOf = (m: unknown): Ratio => Ratio.decimal(String((m as JsonObject)["amount"]));
export const rateOf = (r: unknown): Ratio => Ratio.percent(String((r as JsonObject)["value"]));
export const rateJson = (fraction: Ratio): JsonObject => ({ value: fraction.mul(Ratio.of(100)).round("HALF_UP_TO_PAISA").toFixed(2), basis: "PER_ANNUM" });
export const tenureOf = (t: unknown) => ({ duration: Number((t as JsonObject)["duration"]), unit: String((t as JsonObject)["unit"]) as TenureUnit });
export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const stagesOtherThan = (a: JsonObject, stage: string): JsonObject[] => (Array.isArray(a["stageStatus"]) ? (a["stageStatus"] as JsonObject[]).filter((x) => x["stage"] !== stage) : []);
export const firstParty = (a: JsonObject): string => String((Array.isArray(a["parties"]) ? (a["parties"] as JsonObject[])[0]?.["partyId"] : undefined) ?? "PTY-1");
/** The VKYC window after funding, for scripted transactions (P-14). */
export const VKYC_WINDOW_MS = 30_000;
/** `n` business days (Monday to Friday) after `from`, at the same time of day. */
export function addBusinessDays(from: Date, n: number): Date {
  const d = new Date(from.getTime());
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) left--;
  }
  return d;
}

export const RATE_CARD_PATH = new URL("../../fixtures/rate-card.source.json", import.meta.url);

export interface Bucket {
  tenureFrom: { duration: number; unit: TenureUnit };
  tenureTo: { duration: number; unit: TenureUnit };
  amountSlabFrom: JsonObject;
  amountSlabTo: JsonObject;
  customerCategory: string;
  payoutFrequency: string;
  interestRate: JsonObject;
  effectiveYield: JsonObject;
  compounding: JsonObject;
}

/** Loads the rate card and computes every bucket's effectiveYield (mandatory on every bucket). */
export function loadRateCard(): JsonObject {
  const { card } = JSON.parse(readFileSync(RATE_CARD_PATH, "utf8")) as { card: JsonObject };
  for (const b of card["buckets"] as unknown as Bucket[]) {
    const c = b.compounding;
    b.effectiveYield = { value: effectiveYield(rateOf(b.interestRate), c["frequency"] as CompoundingFrequency, b.payoutFrequency as PayoutFrequency).toFixed(2), basis: "PER_ANNUM" };
  }
  return card;
}

export interface AppRecord {
  application: JsonObject;
  /** The investor app that signed application_create (P-8). */
  holder: string;
  quote: JsonObject;
  investor: { subscriberId: string; uri: string };
  transactionId: string;
  parties: Map<string, JsonObject>;
  nomination?: JsonObject;
  noNomineeDeclaration?: JsonObject;
  paymentInstruction?: JsonObject;
  /** Refunds raised against the application (payment_read returns them all). */
  refunds: JsonObject[];
  /** The state the application had when its quote expired (P-13). */
  stateBeforeExpiry?: string;
}

/** How a scripted transaction's issuer-initiated steps are sent (P-14). */
export interface Script {
  /** Hold kyc_initiate's callback this long, so on_kyc_status can overtake it (scenario 38). */
  holdKycCallbackMs?: number;
}

export interface DepositRecord {
  deposit: JsonObject;
  /** The investor app that holds it; absent for the pre-loaded worked deposit (P-8). */
  holder?: string;
  /** The holder's PANs, for portfolio_query and KYC standing (P-10). */
  pans: string[];
  /** Documents the issuer holds for this deposit. */
  documents: JsonObject[];
  /** Lifecycle events emitted on it. */
  events: JsonObject[];
  category: string;
  partialWithdrawals: number;
}

export interface IssuerOptions {
  templates: Templates;
  codes: ErrorCodes;
  identity: Identity;
  now?: () => Date;
  /** Delay before payment realisation and booking (P-4). */
  realisationDelayMs?: number;
  callbackDelayMs?: number;
  /** The VKYC window after funding for scripted transactions (P-14); default 30 seconds. */
  vkycWindowMs?: number;
}

export type Err = { code: string; message: string; fieldPath?: string; reference?: string };


export function maskOf(value: string): string {
  return value.length <= 4 ? "X".repeat(value.length) : "X".repeat(value.length - 4) + value.slice(-4);
}

export function maskAccount(a: JsonObject): JsonObject {
  const out = clone<JsonObject>(a);
  if (typeof out["accountNumber"] === "string") out["maskedAccountNumber"] = maskOf(out["accountNumber"] as string);
  delete out["accountNumber"];
  if (typeof out["vpa"] === "string") {
    const vpa = out["vpa"] as string;
    out["maskedAccountNumber"] = maskOf(vpa.split("@")[0] ?? vpa);
  }
  return out;
}

/** PrematureWithdrawalTerms (JSON) → the engine's: `bands`, or the single-band shorthand. */
export function withdrawalTermsOf(t: JsonObject): WithdrawalTerms {
  const penalty = (p: unknown) => (p === undefined ? undefined : isObj(p) && "value" in p ? Ratio.decimal(String(p["value"])) : isObj(p) ? Ratio.decimal(String(p["amount"])) : undefined);
  const bands = Array.isArray(t["bands"])
    ? (t["bands"] as JsonObject[]).map((b) => ({
        holdingFrom: tenureOf(b["holdingFrom"]),
        ...(b["holdingTo"] ? { holdingTo: tenureOf(b["holdingTo"]) } : {}),
        rateApplicable: b["rateApplicable"] as "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY",
        penaltyBasis: b["penaltyBasis"] as "RATE_REDUCTION",
        ...(penalty(b["penaltyValue"]) ? { penaltyValue: penalty(b["penaltyValue"])! } : {}),
      }))
    : [
        {
          holdingFrom: { duration: 0, unit: "DAY" as const },
          rateApplicable: (t["rateApplicable"] as "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY") ?? "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY",
          penaltyBasis: (t["penaltyBasis"] as "RATE_REDUCTION") ?? "NONE",
          ...(penalty(t["penaltyValue"]) ? { penaltyValue: penalty(t["penaltyValue"])! } : {}),
        },
      ];
  return {
    allowed: t["allowed"] === true,
    ...(t["minimumHoldingPeriod"] ? { minimumHoldingPeriod: tenureOf(t["minimumHoldingPeriod"]) } : {}),
    ...(t["noInterestBefore"] ? { noInterestBefore: tenureOf(t["noInterestBefore"]) } : {}),
    bands,
  };
}

export function bandJson(terms: JsonObject, band: { holdingFrom: { duration: number; unit: string } }): JsonObject | undefined {
  const list = Array.isArray(terms["bands"]) ? (terms["bands"] as JsonObject[]) : [];
  return clone<JsonObject>(list.find((b) => sameJson(tenureOf(b["holdingFrom"]), band.holdingFrom)) ?? list[0]);
}

export function partialTermsOf(t: JsonObject | undefined) {
  if (!t) return { allowed: false };
  const max = isObj(t["maximumWithdrawal"]) ? (t["maximumWithdrawal"] as JsonObject) : {};
  const per = isObj(t["maxWithdrawals"]) ? (t["maxWithdrawals"] as JsonObject) : {};
  return {
    allowed: t["allowed"] === true,
    ...(t["minimumWithdrawal"] ? { minimumWithdrawal: amountOf(t["minimumWithdrawal"]) } : {}),
    ...(max["amount"] ? { maximumAmount: amountOf(max["amount"]) } : {}),
    ...(typeof max["percentOfPrincipal"] === "number" ? { maximumPercentOfPrincipal: Ratio.decimal(String(max["percentOfPrincipal"])) } : {}),
    ...(t["multiples"] ? { multiples: amountOf(t["multiples"]) } : {}),
    ...(t["minimumRemainingBalance"] ? { minimumRemainingBalance: amountOf(t["minimumRemainingBalance"]) } : {}),
    ...(typeof per["perDeposit"] === "number" ? { maxPerDeposit: per["perDeposit"] as number } : {}),
    ...(t["minimumHoldingPeriod"] ? { minimumHoldingPeriod: tenureOf(t["minimumHoldingPeriod"]) } : {}),
    ...(Array.isArray(t["payoutFrequenciesEligible"]) ? { payoutFrequenciesEligible: (t["payoutFrequenciesEligible"] as string[]).slice() } : {}),
  };
}

export function lowestRate(card: JsonObject, category: string, payout: string): Ratio | undefined {
  let low: Ratio | undefined;
  for (const b of card["buckets"] as unknown as Bucket[]) {
    if (b.customerCategory !== category || b.payoutFrequency !== payout) continue;
    const r = rateOf(b.interestRate);
    if (!low || r.cmp(low) < 0) low = r;
  }
  return low;
}

/** The playground issuer's name and licence, as the index lists it. */
export const ISSUER_NAME = "FD Workbench Issuer (playground)";
export const ISSUER_LICENCE = "SCB";

/** The PANs among Identifier values (as submitted; a masked value is never a PAN). */
export function panList(identifiers: unknown): string[] {
  return Array.isArray(identifiers) ? (identifiers as JsonObject[]).filter((i) => i["type"] === "PAN" && typeof i["value"] === "string").map((i) => String(i["value"])) : [];
}

/** The worked journey holder's PAN, from the spec's own party_submit example (P-10). */
export function workedJourneyPan(t: Templates["templates"]): string | undefined {
  const parties = (((t["party_submit"]?.request?.body as JsonObject | undefined)?.["message"] as JsonObject | undefined)?.["parties"] as JsonObject[] | undefined) ?? [];
  return parties.flatMap((p) => panList(p["identifiers"]))[0];
}
