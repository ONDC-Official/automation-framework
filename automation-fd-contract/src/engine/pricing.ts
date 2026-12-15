/**
 * Finding the fixture price for a requested deposit: scheme, rate card, bucket and price point.
 * Phase 1: no interest computation — the projected maturity amount is the price point's,
 * scaled to the principal.
 */
import type { FdFixtures, PricePoint } from "../fixtures/index.js";
import { isRecord, jsonEqual } from "../json.js";
import { toPaise } from "./money.js";
import type { Json } from "./types.js";

const UNIT_DAYS: Record<string, number> = { DAY: 1, MONTH: 30.4375, YEAR: 365.25 };

/** A tenure's approximate length in days, for range comparisons only. */
export function tenureDays(tenure: Json): number {
  return isRecord(tenure) ? Number(tenure.duration) * (UNIT_DAYS[String(tenure.unit)] ?? Number.NaN) : Number.NaN;
}

export interface Price {
  scheme: Json;
  rateCard: Json;
  bucket: Json;
  pricePoint: PricePoint;
}

export interface PriceProblem {
  fieldPath: string;
  message: string;
}

/** The price for a request, or the first reason the issuer cannot price it. */
export function priceFor(fixtures: FdFixtures, schemeId: unknown, depositTerms: Json, customerCategory: string): Price | PriceProblem {
  const scheme = fixtures.schemes.find((s) => s.schemeId === schemeId);
  if (!scheme) return { fieldPath: "/message/schemeId", message: `scheme ${String(schemeId)} is not offered` };
  const terms = isRecord(depositTerms) ? depositTerms : {};
  const tenure = terms.tenure;
  if (!Array.isArray(scheme.tenureOptions) || !scheme.tenureOptions.some((t) => jsonEqual(t, tenure))) {
    return { fieldPath: "/message/depositTerms/tenure", message: `tenure ${JSON.stringify(tenure)} is not one of the scheme's tenureOptions` };
  }
  if (!Array.isArray(scheme.payoutFrequencies) || !scheme.payoutFrequencies.includes(terms.payoutFrequency as string)) {
    return { fieldPath: "/message/depositTerms/payoutFrequency", message: `payout frequency ${String(terms.payoutFrequency)} is not offered by the scheme` };
  }
  const instruction = isRecord(terms.maturityInstruction) ? terms.maturityInstruction.instruction : undefined;
  if (!Array.isArray(scheme.maturityOptionsSupported) || !scheme.maturityOptionsSupported.includes(instruction as string)) {
    return { fieldPath: "/message/depositTerms/maturityInstruction/instruction", message: `maturity instruction ${String(instruction)} is not supported by the scheme` };
  }
  const principal = isRecord(terms.principal) ? terms.principal : undefined;
  const bounds = scheme.amountBounds as Json;
  let paise: bigint;
  try {
    paise = toPaise(String(principal?.amount));
  } catch {
    return { fieldPath: "/message/depositTerms/principal", message: "the principal is not an amount" };
  }
  if (bounds?.min && paise < toPaise(bounds.min.amount)) return { fieldPath: "/message/depositTerms/principal", message: `the principal is below the scheme's minimum ${bounds.min.amount}` };
  if (bounds?.max && paise > toPaise(bounds.max.amount)) return { fieldPath: "/message/depositTerms/principal", message: `the principal is above the scheme's maximum ${bounds.max.amount}` };
  if (bounds?.multiples && paise % toPaise(bounds.multiples.amount) !== 0n) {
    return { fieldPath: "/message/depositTerms/principal", message: `the principal is not a multiple of ${bounds.multiples.amount}` };
  }
  const days = tenureDays(tenure);
  for (const rateCard of fixtures.rateCards.filter((rc) => rc.schemeId === schemeId)) {
    const buckets = Array.isArray(rateCard.buckets) ? (rateCard.buckets as Json[]) : [];
    const bucket = buckets.find(
      (b) =>
        b.customerCategory === customerCategory &&
        b.payoutFrequency === terms.payoutFrequency &&
        b.callable !== false &&
        tenureDays(b.tenureFrom) <= days &&
        days <= tenureDays(b.tenureTo),
    );
    if (!bucket) continue;
    const pricePoint = fixtures.pricePoints.find(
      (p) =>
        p.schemeId === schemeId &&
        p.rateCardId === rateCard.rateCardId &&
        jsonEqual(p.tenure, tenure) &&
        p.payoutFrequency === terms.payoutFrequency &&
        p.customerCategory === customerCategory,
    );
    if (!pricePoint) continue;
    return { scheme, rateCard, bucket, pricePoint };
  }
  return { fieldPath: "/message/customerCategory", message: `no ${customerCategory} rate for this tenure and payout frequency` };
}

export function isPrice(value: Price | PriceProblem): value is Price {
  return "pricePoint" in value;
}
