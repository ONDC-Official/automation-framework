/** What every L2 check gets: one message from the participant, the step it completes, and the flow so far. */
import type { Exchange, JsonObject } from "@ondc-fd/fd-transport";
import type { FlowConfig, FlowStep } from "../../../fd-mock-service/index.ts";
import type { TransactionCache } from "../../../fd-mock-service/index.ts";

/**
 * Which of the participant's messages this is:
 *   request    the investor app's request (BAP session)
 *   answer     the issuer's SYNC answer to the workbench's request (BPP session)
 *   ack        the issuer's ACK or NACK of the workbench's async request (BPP session)
 *   callback   the issuer's callback or webhook (BPP session)
 */
export type MessageKind = "request" | "answer" | "ack" | "callback";

export interface Message {
  flow: FlowConfig;
  /** The flow's transaction so far, before this message. */
  t: TransactionCache;
  e: Exchange;
  participant: "BAP" | "BPP";
  kind: MessageKind;
  /** The step the message completes. */
  step: FlowStep;
  /** The participant's message (the request, the answer or ACK, the callback). */
  body: JsonObject;
}

/**
 * One kind of L2 check. Returns why the step is an ERROR (one line each, `<step>: <problem>`),
 * `success: true` when the message settles the step as a SUCCESS on its own (an expected refusal),
 * and `applied: true` when it had something to judge on this message (the report lists it as passed).
 */
export type Check = (m: Message) => { findings: string[]; success?: boolean; applied?: boolean };

/** The refusal the flow expects for the request `request` (and its callback `callback`). */
export function expectedRefusal(request: FlowStep | undefined, callback?: FlowStep): string | undefined {
  const d = request?.scenario ?? {};
  return d.expectError ?? callback?.scenario?.expectError ?? (d.staleVersion ? "FD-PROTOCOL-0011" : undefined) ?? (d.wrongDigest ? "FD-PRODUCT-0011" : undefined);
}
