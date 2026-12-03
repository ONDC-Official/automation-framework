/**
 * The terms hash, on every message (a protocol rule, so no flow has to ask): a quote in the message
 * hashes to its own termsDigest, and every quoteDigest it echoes (message, application, deposit) is
 * the termsDigest of its quote. `termsMatchQuote` on a step also requires one to be there.
 */
import type { JsonObject } from "@ondc-fd/fd-transport";
import { termsDigest } from "@ondc-fd/fd-calculations";
import { obj } from "../../../utils/json.ts";
import type { Check } from "./check-context.ts";

export const terms: Check = ({ t, kind, step, body }) => {
  const findings: string[] = [];
  if (kind === "ack") return { findings };
  const m = obj(body["message"]);
  const own = obj(m["quote"]);
  // The quotes of the flow so far (the quote answers in its transaction), newest last, and the message's own.
  const known: JsonObject[] = t.apiList.map((a) => obj(obj(obj(a.response)["message"])["quote"])).filter((q) => typeof q["quoteId"] === "string");
  if (typeof own["quoteId"] === "string") known.push(own);
  let checked = 0;
  if (typeof own["quoteId"] === "string") {
    checked++;
    const want = termsDigest(own).value;
    if (obj(own["termsDigest"])["value"] !== want) findings.push(`${step.key}: the quote's termsDigest is not the hash of its terms (recomputed ${want.slice(0, 12)}…)`);
  }
  for (const [where, holder] of [["/message", m], ["/message/application", obj(m["application"])], ["/message/deposit", obj(m["deposit"])]] as const) {
    const echoed = obj(holder["quoteDigest"])["value"];
    if (typeof echoed !== "string") continue;
    checked++;
    const quoteId = holder["quoteId"] ?? m["quoteId"];
    const quote = [...known].reverse().find((q) => q["quoteId"] === quoteId) ?? known.at(-1);
    if (!quote) findings.push(`${step.key}: ${where}/quoteDigest cannot be checked: no quote in this flow`);
    else if (echoed !== obj(quote["termsDigest"])["value"]) findings.push(`${step.key}: ${where}/quoteDigest is not the termsDigest of quote ${String(quote["quoteId"])}`);
  }
  if (!checked && step.scenario?.termsMatchQuote === true) findings.push(`${step.key}: the message carries no quote or quoteDigest to check against the quote's terms`);
  return { findings, applied: checked > 0 || step.scenario?.termsMatchQuote === true };
};
