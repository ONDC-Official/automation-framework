/**
 * Inbound stage: the answer to an accepted message. A SYNC result gets the reply context and
 * inReplyTo, and must itself be valid against the response schema (otherwise it is the workbench's
 * defect); an ASYNC or receipted message gets an ACK (202 for ASYNC, 200 otherwise), and its
 * follow-ups are handed back to be scheduled. A handler's business refusal becomes a Rejection.
 */
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import type { Route } from "@ondc-fd/fd-routes";
import type { FdValidator } from "@ondc-fd/fd-schemas";
import { istTimestamp } from "@ondc-fd/fd-wire";
import type { Finding, InboundOutcome, JsonObject, OutboundPlan } from "../types.ts";
import { firstSchemaError } from "./message.ts";
import { Rejection } from "./rejection.ts";

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);

export interface AnswerDeps {
  codes: ErrorCodes;
  validator: FdValidator;
  now: () => Date;
}

/** The HTTP status and body for `outcome`, and any follow-ups to send. Throws a Rejection for a refusal. */
export function answer(route: Route, method: string, replyContext: JsonObject, outcome: InboundOutcome, findings: Finding[], d: AnswerDeps): { status: number; body: JsonObject; followUps: OutboundPlan[] } {
  if (outcome.kind === "nack") {
    const code = d.codes.get(outcome.code);
    if (!code) {
      findings.push({ severity: "error", code: "WORKBENCH_DEFECT", message: `the simulator named an uncatalogued code ${outcome.code}` });
      throw new Rejection(d.codes.transport("INTERNAL_ERROR"), "the workbench could not produce an answer");
    }
    throw new Rejection(code, outcome.message, outcome.fieldPath);
  }
  if (outcome.kind === "sync") {
    const out = outcome.body;
    out["context"] = method === "GET" ? replyContext : { ...replyContext, timestamp: istTimestamp(d.now()) };
    const env = isObj(out["fdEnvelope"]) ? (out["fdEnvelope"] as JsonObject) : (out["fdEnvelope"] = {});
    if (method === "GET") delete env["inReplyTo"];
    else env["inReplyTo"] = replyContext["message_id"] as string;
    const check = d.validator.validateAt(route.responseSchema!, out);
    if (!check.valid) {
      const first = firstSchemaError(check.errors);
      findings.push({ severity: "error", code: "WORKBENCH_DEFECT", message: `the workbench's own answer is invalid: ${first.message}`, fieldPath: first.fieldPath });
      throw new Rejection(d.codes.transport("INTERNAL_ERROR"), "the workbench produced an invalid answer");
    }
    return { status: 200, body: out, followUps: [] };
  }
  return { status: outcome.kind === "async" ? 202 : 200, body: { context: replyContext, message: { ack: { status: "ACK" } } }, followUps: outcome.followUps ?? [] };
}
