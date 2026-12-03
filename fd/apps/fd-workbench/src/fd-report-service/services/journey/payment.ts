/** A payment instruction is for the quoted principal. */
import { isObj } from "../../../utils/json.ts";
import type { JourneyCheck } from "./journey-context.ts";
import { at, moneyEqual, msgOf } from "./journey-context.ts";

export const payment: JourneyCheck = (m, l) => {
  const p = msgOf(m.body)["paymentInstruction"];
  if (!isObj(p)) return null;
  const app = typeof p["applicationId"] === "string" ? l.applications.get(p["applicationId"]) : undefined;
  const q = app?.quoteId ? l.quotes.get(app.quoteId) : undefined;
  if (!q) return null;
  if (!moneyEqual(p["amount"], q["requestedAmount"])) return [at(`the payment instruction's amount ${String((p["amount"] as Record<string, unknown> | undefined)?.["amount"])} is not the quoted principal`, "/message/paymentInstruction/amount")];
  return [];
};
