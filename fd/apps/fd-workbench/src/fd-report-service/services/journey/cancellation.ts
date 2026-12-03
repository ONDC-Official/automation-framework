/** An accepted cancellation: REFUND_PENDING on the issuer when funds were realised (refund within T+2), else CANCELLED. */
import { isObj } from "../../../utils/json.ts";
import type { JourneyCheck } from "./journey-context.ts";
import { at, businessBound, fundsRealised, msgOf, paymentOf } from "./journey-context.ts";

export const cancellation: JourneyCheck = (m, l) => {
  const app = msgOf(m.body)["application"];
  if (m.action !== "on_application_cancel" || m.refused || !m.request || !isObj(app)) return null;
  const ptr = "/message/application";
  if (!fundsRealised(l, app["applicationId"])) return app["state"] !== "CANCELLED" ? [at(`no funds were realised, so the cancellation leaves the application CANCELLED, not ${String(app["state"])}`, `${ptr}/state`)] : [];
  if (app["state"] !== "REFUND_PENDING") {
    return [at(`funds were realised on ${String(paymentOf(l, app["applicationId"])?.["paymentInstructionId"] ?? "the payment")}, so the cancellation must leave the application REFUND_PENDING with the refund obliged on the issuer, not ${String(app["state"])}: cancelling is never a way for money to go missing`, `${ptr}/state`)];
  }
  const out: string[] = [];
  if (typeof app["obligedParty"] !== "string" || !app["obligedParty"].startsWith("N-02")) out.push(at(`REFUND_PENDING names ${JSON.stringify(app["obligedParty"])} as the obliged party; the refund obligation is the issuer's (N-02)`, `${ptr}/obligedParty`));
  if (typeof app["slaDeadline"] !== "string" || !(Date.parse(app["slaDeadline"]) <= businessBound(Date.parse(m.request.at), 2))) out.push(at(`a refund after a cancellation is initiated within T+2 business days; slaDeadline is ${JSON.stringify(app["slaDeadline"])}`, `${ptr}/slaDeadline`));
  return out;
};
