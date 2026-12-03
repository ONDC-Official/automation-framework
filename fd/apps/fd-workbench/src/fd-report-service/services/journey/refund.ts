/**
 * A refund: for the payment realised, back to its source account, the trigger the facts imply, due
 * within its SLA, moving forward only, and the application in step. payment_read lists every
 * refund pushed so far, no older than pushed (FD-REF-03).
 */
import { isObj } from "../../../utils/json.ts";
import type { JourneyCheck } from "./journey-context.ts";
import { at, businessBound, correlationOf, msgOf, moneyEqual, paymentOf, REFUND_STATE_RANK, refundSlaDays, sameAccount } from "./journey-context.ts";

export const refund: JourneyCheck = (m, l) => {
  const msg = msgOf(m.body);
  const out: string[] = [];
  const r = msg["refund"];
  const readsRefunds = m.action === "payment_read" && m.kind === "answer" && !m.refused;
  if (!isObj(r) && !readsRefunds) return null;
  if (isObj(r)) {
    const ptr = "/message/refund";
    const corr = correlationOf(m.body);
    if (corr["refundId"] !== undefined && corr["refundId"] !== r["refundId"]) out.push(at(`correlation.refundId ${String(corr["refundId"])} is not the refund's ${String(r["refundId"])}`, "/fdEnvelope/correlation/refundId"));
    if (typeof r["applicationId"] !== "string" || !l.applications.has(r["applicationId"])) {
      if (l.applications.size) out.push(at(`the refund is for application ${String(r["applicationId"])}, which the investor app did not create in this flow`, `${ptr}/applicationId`));
      return out;
    }
    const payment = paymentOf(l, r["applicationId"]);
    if (!payment || payment["paymentInstructionId"] !== r["paymentInstructionId"]) {
      out.push(at(`the refund names payment instruction ${String(r["paymentInstructionId"])}, not the application's ${String(payment?.["paymentInstructionId"] ?? "(none)")}`, `${ptr}/paymentInstructionId`));
    } else {
      if (!moneyEqual(r["amount"], payment["amount"])) out.push(at(`the refund is for ${String((r["amount"] as Record<string, unknown> | undefined)?.["amount"])}, not the ${String((payment["amount"] as Record<string, unknown> | undefined)?.["amount"])} realised`, `${ptr}/amount`));
      const destination = r["destinationAccount"];
      if (!isObj(destination)) out.push(at("the refund names no destinationAccount: a refund returns to the source account, and says which (FD-REF-03)", `${ptr}/destinationAccount`));
      else {
        if (!sameAccount(destination, payment["sourceAccount"])) out.push(at("the refund goes to an account other than the source of the payment: a refund returns to the source account (FD-REF-03)", `${ptr}/destinationAccount`));
        if (typeof destination["accountNumber"] === "string") out.push(at("destinationAccount carries a full account number; a response carries it masked", `${ptr}/destinationAccount/accountNumber`));
      }
    }
    const cancel = l.cancels.find((c) => correlationOf(c.body)["applicationId"] === r["applicationId"]);
    if (cancel && r["trigger"] !== "INVESTOR_CANCELLATION") out.push(at(`the investor cancelled after funding, so the trigger is INVESTOR_CANCELLATION, not ${String(r["trigger"])}`, `${ptr}/trigger`));
    else if (!cancel && r["trigger"] === "INVESTOR_CANCELLATION") out.push(at("the trigger is INVESTOR_CANCELLATION, but the investor cancelled nothing", `${ptr}/trigger`));
    const trigger = cancel ? "INVESTOR_CANCELLATION" : r["trigger"];
    const days = refundSlaDays(trigger);
    const from = cancel ? Date.parse(cancel.at) : (l.refundPendingAt.get(r["applicationId"]) ?? Date.parse(m.at));
    if (!(Date.parse(String(r["slaDeadline"])) <= businessBound(from, days))) out.push(at(`a ${String(trigger)} refund is due within T+${days} business day${days > 1 ? "s" : ""}; slaDeadline is ${JSON.stringify(r["slaDeadline"])}`, `${ptr}/slaDeadline`));
    const prior = typeof r["refundId"] === "string" ? l.refunds.get(r["refundId"]) : undefined;
    if (prior) {
      const was = REFUND_STATE_RANK[String(prior["state"])] ?? -1;
      const rank = REFUND_STATE_RANK[String(r["state"])] ?? -1;
      if (rank < was || (was === 3 && r["state"] !== prior["state"])) out.push(at(`refund ${String(r["refundId"])} was ${String(prior["state"])}; it cannot move to ${String(r["state"])}`, `${ptr}/state`));
    }
    if (r["state"] === "COMPLETED" && typeof r["completedAt"] !== "string") out.push(at("a COMPLETED refund states completedAt", `${ptr}/completedAt`));
    const app = msg["application"];
    if (isObj(app) && r["state"] !== "FAILED") {
      const want = r["state"] === "COMPLETED" ? "REFUNDED" : "REFUND_PENDING";
      if (app["state"] !== want) out.push(at(`a ${String(r["state"])} refund leaves the application ${want}; it is ${String(app["state"])}`, "/message/application/state"));
    }
  }
  if (m.action === "payment_read" && m.kind === "answer" && !m.refused) {
    const applicationId = correlationOf(m.request?.body ?? {})["applicationId"] ?? (msg["paymentInstruction"] as Record<string, unknown> | undefined)?.["applicationId"];
    const listed = Array.isArray(msg["refunds"]) ? (msg["refunds"] as unknown[]) : [];
    for (const seen of [...l.refunds.values()].filter((x) => x["applicationId"] === applicationId)) {
      const i = listed.findIndex((x) => isObj(x) && x["refundId"] === seen["refundId"]);
      if (i < 0) out.push(at(`refund ${String(seen["refundId"])}, pushed on on_refund_status, is not in payment_read's refunds: a missed push must be recoverable here`, "/message/refunds"));
      else if ((REFUND_STATE_RANK[String((listed[i] as Record<string, unknown>)["state"])] ?? -1) < (REFUND_STATE_RANK[String(seen["state"])] ?? -1)) out.push(at(`payment_read states refund ${String(seen["refundId"])} ${String((listed[i] as Record<string, unknown>)["state"])}, older than the ${String(seen["state"])} already pushed`, `/message/refunds/${i}/state`));
    }
  }
  return out;
};
