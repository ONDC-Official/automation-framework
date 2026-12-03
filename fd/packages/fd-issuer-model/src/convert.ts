/** Small conversions the issuer model uses: JSON, money, rates, tenures, business days. */
import type { Json, JsonObject } from "@ondc-fd/fd-transport";
import type { TenureUnit } from "@ondc-fd/fd-calculations";
import { Ratio } from "@ondc-fd/fd-calculations";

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
