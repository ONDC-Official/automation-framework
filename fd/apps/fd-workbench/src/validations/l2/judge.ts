/**
 * The flow's own checks on the participant's messages (L2 for one step of one flow). Finds the step
 * a message completes, says which of the participant's messages it is, and runs the checks
 * (checks/, one file per kind) on it. Any finding makes the step an ERROR on the flow screen; an
 * expected refusal makes it a SUCCESS; otherwise the mock's own rule (ACK/NACK) decides.
 */
import type { Exchange } from "@ondc-fd/fd-transport";
import type { Message, MessageKind } from "./checks/check-list.ts";
import { CHECKS } from "./checks/check-list.ts";
import type { FlowConfig } from "../../fd-mock-service/index.ts";
import { isObj, obj, parse } from "../../utils/json.ts";
import type { TransactionCache } from "../../fd-mock-service/index.ts";
import { buildFlowMap } from "../../fd-mock-service/index.ts";

export interface Judgement {
  /** The step the message completes. */
  step: string;
  /** SUCCESS or ERROR for that step, decided by the flow (overrides ACK/NACK); absent: the mock's own rule decides. */
  subStatus?: "SUCCESS" | "ERROR";
  /** Why it is an ERROR, one line each. */
  findings: string[];
  /** For each finding, the check kind that made it (checks/index.ts), in the same order. */
  rules?: string[];
  /** The check kinds that settled the step as a SUCCESS on their own (an expected refusal). */
  passed?: string[];
}

/**
 * Judges `e`, a message of flow `flow` whose transaction so far is `t` (before `e`), in a session
 * whose participant is `participant`. Undefined when the flow says nothing about it.
 */
export function judge(flow: FlowConfig, t: TransactionCache, e: Exchange, participant: "BAP" | "BPP"): Judgement | undefined {
  if (!e.action) return undefined;
  const pending = buildFlowMap(t, flow, "AVAILABLE").sequence.find((s) => s.status !== "COMPLETE" && s.actionType === e.action);
  const step = pending ? flow.sequence.find((s) => s.key === pending.actionId) : undefined;
  if (!step) return undefined;

  // Which of the participant's messages `e` carries. The workbench's own messages are not judged.
  let kind: MessageKind;
  let body;
  if (participant === "BAP") {
    if (e.direction !== "in") return undefined;
    kind = "request";
    body = parse(e.requestBody);
  } else if (e.direction === "out") {
    body = parse(e.responseBody);
    kind = isObj(obj(body["message"])["ack"]) ? "ack" : "answer";
  } else {
    kind = "callback";
    body = parse(e.requestBody);
  }

  const m: Message = { flow, t, e, participant, kind, step, body };
  const findings: string[] = [];
  const rules: string[] = [];
  const passed: string[] = [];
  let success = false;
  for (const { name, check } of CHECKS) {
    const r = check(m);
    findings.push(...r.findings);
    rules.push(...r.findings.map(() => name));
    if (r.success === true || (r.applied === true && r.findings.length === 0)) passed.push(name);
    success ||= r.success === true;
  }
  if (findings.length) return { step: step.key, subStatus: "ERROR", findings, rules };
  if (success) return { step: step.key, subStatus: "SUCCESS", findings, passed };
  // Checks that applied and passed: listed in the report; the step's status is the mock's own rule.
  return passed.length ? { step: step.key, findings, passed } : undefined;
}
