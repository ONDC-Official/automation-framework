/** The application an issuer message carries: one the investor app created, identifiers masked, versions, the quote it is on. */
import { isObj } from "../../../utils/json.ts";
import type { JourneyCheck } from "./journey-context.ts";
import { at, bodyHash, correlationOf, identifierValues, msgOf } from "./journey-context.ts";

export const application: JourneyCheck = (m, l) => {
  const app = msgOf(m.body)["application"];
  if (!isObj(app) || l.applications.size === 0) return null;
  const ptr = "/message/application";
  const id = app["applicationId"];
  const held = typeof id === "string" ? l.applications.get(id) : undefined;
  if (!held) return [at(`application ${String(id)} is not one the investor app created in this flow`, `${ptr}/applicationId`)];
  const out = identifierValues(app).map((p) => at("a response carries an identifier's value; only maskedValue may be returned", `${ptr}${p}`));
  const version = app["version"];
  if (!Number.isInteger(version)) return out;
  const v = version as number;
  const seen = l.versionsSeen.get(id as string)?.get(v);
  if (seen !== undefined && seen !== bodyHash(app)) out.push(at(`application ${String(id)} version ${v} was seen before with different content: every change increments the version`, `${ptr}/version`));
  const req = m.request;
  const decided = req ? correlationOf(req.body)["applicationVersion"] : undefined;
  if (req && correlationOf(req.body)["applicationId"] === id) {
    if (m.refused) {
      if (Number.isInteger(decided) && v < (decided as number)) out.push(at(`the refusal states version ${v}, older than the ${String(decided)} the request was decided against`, `${ptr}/version`));
    } else {
      const expected = req.action === "application_create" ? 1 : Number.isInteger(decided) ? (decided as number) + 1 : undefined;
      if (expected !== undefined && v !== expected) out.push(at(`accepting ${req.action} decided against version ${String(decided ?? "none")} must give version ${expected}, not ${v}`, `${ptr}/version`));
    }
  }
  if (typeof app["quoteId"] === "string" && held.quoteId && app["quoteId"] !== held.quoteId) out.push(at(`the application is on quote ${app["quoteId"]}, but the investor app holds ${held.quoteId}`, `${ptr}/quoteId`));
  if (isObj(app["quoteDigest"]) && held.quoteDigest && app["quoteDigest"]["value"] !== held.quoteDigest) out.push(at("application.quoteDigest is not the termsDigest of the quote as received", `${ptr}/quoteDigest`));
  return out;
};
