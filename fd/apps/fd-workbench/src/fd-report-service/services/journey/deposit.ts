/** The binding guarantee: the deposit carries the quote's terms, unchanged. */
import { isObj } from "../../../utils/json.ts";
import type { JourneyCheck } from "./journey-context.ts";
import { at, jsonEqual, moneyEqual, msgOf } from "./journey-context.ts";

export const deposit: JourneyCheck = (m, l) => {
  const d = msgOf(m.body)["deposit"];
  if (!isObj(d)) return null;
  const ptr = "/message/deposit";
  const app = typeof d["applicationId"] === "string" ? l.applications.get(d["applicationId"]) : undefined;
  const quoteId = typeof d["quoteId"] === "string" ? d["quoteId"] : app?.quoteId;
  const held = quoteId ? l.quotes.get(quoteId) : undefined;
  if (!held) return l.quotes.size ? [at(`the deposit names quote ${String(quoteId)}, which the investor app never received`, `${ptr}/quoteId`)] : null;
  const out: string[] = [];
  if (app?.quoteId && d["quoteId"] !== app.quoteId) out.push(at(`the deposit is on quote ${String(d["quoteId"])}, not the application's ${app.quoteId}`, `${ptr}/quoteId`));
  const checks: [string, boolean][] = [
    ["principal", d["originalPrincipal"] ? moneyEqual(d["originalPrincipal"], held["requestedAmount"]) : moneyEqual(d["principal"], held["requestedAmount"])],
    ["rate", jsonEqual(d["rate"], held["interestRate"])],
    ["effectiveYield", jsonEqual(d["effectiveYield"], held["effectiveYield"])],
    ["tenure", jsonEqual(d["tenure"], held["tenure"])],
    ["payoutFrequency", d["payoutFrequency"] === undefined || d["payoutFrequency"] === held["payoutFrequency"]],
    ["maturityDate", d["maturityDate"] === held["projectedMaturityDate"]],
    ["maturityAmount", moneyEqual(d["maturityAmount"], held["projectedMaturityAmount"])],
    ["prematureWithdrawalTerms", jsonEqual(d["prematureWithdrawalTerms"], held["prematureWithdrawalTerms"])],
    ["partialWithdrawalTerms", held["partialWithdrawalTerms"] === undefined || jsonEqual(d["partialWithdrawalTerms"], held["partialWithdrawalTerms"])],
    ["quoteDigest", d["quoteDigest"] === undefined || jsonEqual(d["quoteDigest"], held["termsDigest"])],
    ["rateCardId", d["rateCardId"] === undefined || d["rateCardId"] === held["rateCardId"]],
  ];
  for (const [field, ok] of checks) if (!ok) out.push(at(`deposit.${field} is not the quote's`, `${ptr}/${field === "principal" && d["originalPrincipal"] ? "originalPrincipal" : field}`));
  return out;
};
