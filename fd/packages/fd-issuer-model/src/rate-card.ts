/** The issuer's rate card: loaded from its fixture with every bucket's effectiveYield computed. */
import { readFileSync } from "node:fs";
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { CompoundingFrequency, PayoutFrequency, TenureUnit } from "@ondc-fd/fd-calculations";
import { effectiveYield, Ratio } from "@ondc-fd/fd-calculations";
import { rateOf } from "./convert.ts";

export const RATE_CARD_PATH = new URL("../fixtures/rate-card.source.json", import.meta.url);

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


export function lowestRate(card: JsonObject, category: string, payout: string): Ratio | undefined {
  let low: Ratio | undefined;
  for (const b of card["buckets"] as unknown as Bucket[]) {
    if (b.customerCategory !== category || b.payoutFrequency !== payout) continue;
    const r = rateOf(b.interestRate);
    if (!low || r.cmp(low) < 0) low = r;
  }
  return low;
}
