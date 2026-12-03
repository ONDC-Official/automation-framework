/**
 * What the investor-app side carries through a flow's transaction (the quote, the application and
 * its version, consents, the booked deposit, …) and how each exchange updates it. The builders send
 * with generate/flow-sender.ts.
 */
import type { Exchange, JsonObject } from "@ondc-fd/fd-transport";
import { isObj, obj, parse } from "../../../utils/json.ts";

/** What the investor-app side has learnt in a flow's transaction. */
export interface InvestorAppMemory {
  quote?: JsonObject;
  /** The quote a re-quote replaced. */
  previousQuote?: JsonObject;
  applicationId?: string;
  version: number;
  consents: Record<string, string>;
  depositId?: string;
  /** The booked deposit, as the issuer stated it. */
  deposit?: JsonObject;
  /** The application as last stated (its resume token, state, deadline and parties). */
  application?: JsonObject;
  /** From discovery: a scheme and rate card the index listed, and the issuer that offers them. */
  discovered?: { schemeId: string; rateCardId: string; issuerSubscriberId: string };
  documentIds: string[];
  /** The PAN the investor app submitted for the application's first party (the issuer states it masked). */
  pan?: string;
  servicingRequestId?: string;
  grievanceId?: string;
  /** action → the path parameters it was last sent with (a `retry` sends it again to the same place). */
  sentTo: Record<string, Record<string, string>>;
}

export const newInvestorAppMemory = (): InvestorAppMemory => ({ version: 1, consents: {}, documentIds: [], sentTo: {} });

/**
 * What an exchange teaches the investor-app side: the application's version (the highest seen,
 * so an older snapshot arriving late never wins, scenario 38) and the booked deposit.
 */
export function learnFrom(c: InvestorAppMemory, e: Exchange, asInvestorApp: boolean): void {
  const inbound = asInvestorApp ? e.direction === "in" : e.direction === "out";
  const m = inbound ? obj(parse(e.requestBody)["message"]) : obj(parse(e.responseBody)["message"]);
  const app = obj(m["application"]);
  if (c.applicationId && app["applicationId"] !== undefined && app["applicationId"] !== c.applicationId) return;
  if (typeof app["version"] === "number" && app["version"] >= c.version) {
    c.version = app["version"];
    c.application = structuredClone(app);
  }
  if (isObj(m["deposit"]) && typeof m["deposit"]["depositId"] === "string") {
    c.depositId = m["deposit"]["depositId"];
    c.deposit = structuredClone(m["deposit"]);
  }
}
