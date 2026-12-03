/** The scheme's withdrawal terms (JSON) as fd-calculations takes them. */
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { WithdrawalTerms } from "@ondc-fd/fd-calculations";
import { Ratio } from "@ondc-fd/fd-calculations";
import { isObj, clone, amountOf, tenureOf, sameJson } from "./convert.ts";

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
