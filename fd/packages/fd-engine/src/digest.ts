import { createHash } from "node:crypto";

/**
 * JSON Canonicalization Scheme (RFC 8785) for JSON values: object members sorted by their
 * names' UTF-16 code units, recursively; arrays in order; no whitespace; strings and numbers
 * serialised as ECMAScript's JSON.stringify serialises them, which is what RFC 8785 specifies.
 */
export function jcs(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new RangeError("RFC 8785 has no representation for a non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${jcs(v)}`).join(",")}}`;
  }
  throw new RangeError(`not a JSON value: ${typeof value}`);
}

/** TermsDigest step 1: exactly these members of the Quote, where present. */
export const TERMS_DIGEST_MEMBERS = [
  "quoteId",
  "issuerSubscriberId",
  "schemeId",
  "rateCardId",
  "requestedAmount",
  "tenure",
  "payoutFrequency",
  "customerCategory",
  "interestRate",
  "effectiveYield",
  "projectedMaturityDate",
  "projectedMaturityAmount",
  "interestScheduleProjection",
  "taxProjection",
  "prematureWithdrawalTerms",
  "partialWithdrawalTerms",
  "validFrom",
  "validTill",
  "bindingConditions",
  "previousQuoteId",
] as const;

/**
 * `TermsDigest` — normative: keep the listed members of the Quote as issued; RFC 8785; BLAKE2b-512;
 * Base64 with padding. Values are compared as issued, so the quote is digested as received.
 */
export function termsDigest(quote: Record<string, unknown>): { algorithm: "BLAKE2B-512-JCS"; value: string } {
  const kept: Record<string, unknown> = {};
  for (const m of TERMS_DIGEST_MEMBERS) if (quote[m] !== undefined) kept[m] = quote[m];
  return { algorithm: "BLAKE2B-512-JCS", value: createHash("blake2b512").update(jcs(kept), "utf8").digest("base64") };
}
