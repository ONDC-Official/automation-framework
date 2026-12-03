/**
 * The issuer's side of a flow: the issuer-initiated webhooks a flow names (on_kyc_status,
 * on_action_required, on_lifecycle_event, …) are built by the issuer model's `push()` when the flow
 * reaches them (P-14, P-15), and sent here. Callbacks are answered by the issuer itself.
 *
 * Adding an issuer webhook: its case in IssuerModel.push (packages/fd-simulator/src/issuer.ts).
 */
import { randomUUID } from "node:crypto";
import type { Exchange, JsonObject } from "@ondc-fd/fd-transport";
import type { RunTarget } from "@ondc-fd/fd-scenarios";
import type { IssuerModel } from "@ondc-fd/fd-issuer-model";
import { istTimestamp } from "@ondc-fd/fd-signing";
import type { FlowStep } from "../../types/flow-types.ts";
import { obj } from "../../../utils/json.ts";

/**
 * Sends the issuer-initiated step `step` on the application in `tx`, as the issuer of `t` (whose
 * model is `issuer`). Waits out a window that has not lapsed yet. A state the step's directive names
 * (`userInputs.state`, `refundState`) must be the one the issuer reached, or nothing is sent.
 */
export async function sendIssuerStep(t: RunTarget, issuer: IssuerModel, step: FlowStep, tx: string): Promise<Exchange[]> {
  const d = step.scenario ?? {};
  const applicationId = issuer.applicationIn(tx);
  if (!applicationId) throw new Error(`${step.key}: no application in this flow yet`);
  for (;;) {
    const r = issuer.push(applicationId, step.type);
    if ("waitMs" in r) {
      await new Promise((res) => setTimeout(res, r.waitMs + 50));
      continue;
    }
    for (const plan of r.plans) {
      const m = obj(plan.body["message"]);
      const state = obj(m["application"])["state"];
      const refundState = obj(m["refund"])["state"];
      if (d.userInputs?.state && state !== d.userInputs.state) throw new Error(`${step.key}: the flow expects state ${d.userInputs.state}; the issuer is at ${String(state)}`);
      if (d.userInputs?.refundState && refundState !== d.userInputs.refundState) throw new Error(`${step.key}: the flow expects refund state ${d.userInputs.refundState}; the refund is ${String(refundState)}`);
    }
    const sent: Exchange[] = [];
    for (const plan of r.plans) {
      const times = d.deliveries ?? 1;
      if (times === 1) {
        sent.push(await t.edge.send("DEPOSIT_ISSUER", plan));
        continue;
      }
      // The same message, byte for byte, delivered concurrently.
      const messageId = randomUUID();
      const timestamp = istTimestamp();
      const edit = { label: `redelivery: the same message_id and bytes, ${times} times`, apply: (b: JsonObject) => Object.assign(obj(b["context"]), { message_id: messageId, timestamp }) };
      sent.push(...(await Promise.all(Array.from({ length: times }, () => t.edge.send("DEPOSIT_ISSUER", { ...plan, body: structuredClone(plan.body), edit })))));
    }
    return sent;
  }
}
