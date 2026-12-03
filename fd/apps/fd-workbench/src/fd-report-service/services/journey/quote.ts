/** A quote: valid at least 30 minutes, on the terms asked for, and a quoteId never reused. Its digest is checked live (checks/terms.ts). */
import { isObj, obj } from "../../../utils/json.ts";
import type { JourneyCheck } from "./journey-context.ts";
import { at, jsonEqual, moneyEqual, msgOf } from "./journey-context.ts";

const MIN_QUOTE_VALIDITY_MS = 30 * 60 * 1000;

export const quote: JourneyCheck = (m, l) => {
  const q = msgOf(m.body)["quote"];
  if (m.action !== "quote_request" || m.kind !== "answer" || !isObj(q) || !m.request) return null;
  const ptr = "/message/quote";
  const out: string[] = [];
  const from = Date.parse(String(q["validFrom"]));
  const till = Date.parse(String(q["validTill"]));
  if (!(till - from >= MIN_QUOTE_VALIDITY_MS)) out.push(at(`validTill is ${Math.round((till - from) / 60000)} minutes after validFrom; the minimum is 30`, `${ptr}/validTill`));
  const asked = msgOf(m.request.body);
  const terms = obj(asked["depositTerms"]);
  if (q["schemeId"] !== asked["schemeId"]) out.push(at(`the quote is for scheme ${String(q["schemeId"])}, not ${String(asked["schemeId"])}`, `${ptr}/schemeId`));
  if (!moneyEqual(q["requestedAmount"], terms["principal"])) out.push(at("requestedAmount is not the principal requested", `${ptr}/requestedAmount`));
  if (!jsonEqual(q["tenure"], terms["tenure"])) out.push(at("the tenure is not the one requested", `${ptr}/tenure`));
  if (q["payoutFrequency"] !== terms["payoutFrequency"]) out.push(at("the payout frequency is not the one requested", `${ptr}/payoutFrequency`));
  const prior = l.quotes.get(String(q["quoteId"]));
  if (prior && !jsonEqual(prior, q)) out.push(at(`quoteId ${String(q["quoteId"])} was already issued with different terms; a quoteId is never reused`, `${ptr}/quoteId`));
  return out;
};
