/**
 * A consent withdrawn: WITHDRAWN, the purpose and data categories it was granted for, exactly one
 * outcome per category, a regulatory basis where data is kept or cannot be unwound (FD-CON-05), and
 * the outcome disclosed at capture (FD-CON-07).
 */
import { isObj } from "../../../utils/json.ts";
import type { JourneyCheck } from "./journey-context.ts";
import { at, jsonEqual, msgOf } from "./journey-context.ts";

const OUTCOMES_NEEDING_BASIS = ["RETAINED_UNDER_OBLIGATION", "CANNOT_BE_UNWOUND"];
const WITHDRAWAL_OUTCOME: Record<string, string> = { PROCESSING_STOPS: "PROCESSING_STOPPED", DATA_PURGED: "PURGED", CANNOT_BE_UNWOUND: "CANNOT_BE_UNWOUND", RETAINED_UNDER_OBLIGATION: "RETAINED_UNDER_OBLIGATION" };

export const withdrawal: JourneyCheck = (m, l) => {
  const msg = msgOf(m.body);
  const c = msg["consent"];
  if (m.action !== "on_consent_withdraw" || m.refused || !isObj(c)) return null;
  const out: string[] = [];
  const granted = typeof c["consentId"] === "string" ? l.consents.get(c["consentId"]) : undefined;
  if (c["state"] !== "WITHDRAWN") out.push(at(`consent ${String(c["consentId"])} is ${String(c["state"])} once its withdrawal is accepted; it must be WITHDRAWN`, "/message/consent/state"));
  if (granted) {
    if (c["purpose"] !== granted["purpose"]) out.push(at(`the consent's purpose is ${String(c["purpose"])}, but it was granted for ${String(granted["purpose"])}`, "/message/consent/purpose"));
    const sorted = (x: unknown) => (Array.isArray(x) ? [...x].map(String).sort() : []);
    if (!jsonEqual(sorted(c["dataCategories"]), sorted(granted["dataCategories"]))) out.push(at("the consent's data categories are not the ones it was granted for", "/message/consent/dataCategories"));
  }
  const categories: string[] = Array.isArray(granted?.["dataCategories"]) ? (granted["dataCategories"] as string[]) : Array.isArray(c["dataCategories"]) ? (c["dataCategories"] as string[]) : [];
  const consequences = Array.isArray(msg["consequences"]) ? (msg["consequences"] as unknown[]) : [];
  const index = new Map<string, number>();
  consequences.forEach((q, i) => {
    if (!isObj(q)) return;
    const where = `/message/consequences/${i}`;
    const category = String(q["dataCategory"]);
    if (!categories.includes(category)) out.push(at(`an outcome for ${category}, which consent ${String(c["consentId"])} never covered`, `${where}/dataCategory`));
    if (index.has(category)) out.push(at(`two outcomes for ${category}: each data category has exactly one`, `${where}/dataCategory`));
    else index.set(category, i);
    if (OUTCOMES_NEEDING_BASIS.includes(String(q["outcome"])) && !(typeof q["regulatoryBasis"] === "string" && q["regulatoryBasis"].trim().length > 0)) out.push(at(`${category} is ${String(q["outcome"])} but cites no regulatoryBasis: what is kept, or cannot be unwound, says under which obligation (FD-CON-05)`, `${where}/regulatoryBasis`));
    if (typeof q["retainedUntil"] === "string" && !(Date.parse(q["retainedUntil"]) > Date.parse(m.at))) out.push(at(`${category} is retained until ${q["retainedUntil"]}, which has already passed`, `${where}/retainedUntil`));
  });
  for (const category of categories) if (!index.has(category)) out.push(at(`no outcome for ${category}, a data category consent ${String(c["consentId"])} covered: each one's consequence is stated`, "/message/consequences"));
  for (const w of Array.isArray(granted?.["withdrawalConsequences"]) ? (granted["withdrawalConsequences"] as unknown[]) : []) {
    const expected = isObj(w) ? WITHDRAWAL_OUTCOME[String(w["consequence"])] : undefined;
    const i = isObj(w) ? index.get(String(w["dataCategory"])) : undefined;
    if (!expected || i === undefined) continue;
    const got = (consequences[i] as Record<string, unknown> | undefined)?.["outcome"];
    if (got !== expected) out.push(at(`${String((w as Record<string, unknown>)["dataCategory"])} was disclosed at capture as ${String((w as Record<string, unknown>)["consequence"])}, so its outcome is ${expected}, not ${String(got)} (FD-CON-07: the consequences are stated at capture, not discovered at withdrawal)`, `/message/consequences/${i}/outcome`));
  }
  return out;
};
