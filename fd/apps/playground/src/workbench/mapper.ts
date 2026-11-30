/**
 * The flow state a Beckn mock service computes for the website (`FlowMap`), for FD: the same
 * resolver chain (sequence, then missed) and the same pending-step truth table as
 * automation-mock-playground-service (`service/flows/mapper/*`), recomputed from the
 * transaction's apiList on every read. FD flows have no forms, no extras and no step inputs, so
 * those branches never apply.
 *
 * One difference, because FD is not Beckn: a step's subStatus. Beckn's is SUCCESS only for an
 * ACK (`message.ack.status`). An FD SYNC operation answers with its result instead of an ACK, so
 * SUCCESS also covers an answer without an `error` (HTTP 2xx).
 */
import type { FlowConfig as Flow, FlowStep as SequenceStep } from "./flow.ts";

export type FlowStatus = "AVAILABLE" | "WORKING" | "SUSPENDED";

export interface ApiData {
  entryType: "API";
  action: string;
  payloadId: string;
  messageId: string;
  response: unknown;
  timestamp: string;
  /** The flow's own check of this message (judge.ts), when the flow says something about it: overrides ACK/NACK. */
  judged?: { subStatus?: "SUCCESS" | "ERROR"; findings: string[]; rules?: string[]; passed?: string[] };
}

export interface TransactionCache {
  sessionId?: string;
  flowId: string;
  latestAction: string;
  latestTimestamp: string;
  type?: "default" | "manual" | "";
  subscriberType: "BAP" | "BPP";
  messageIds: string[];
  apiList: ApiData[];
}

export interface ReducedApiData {
  entryType: "API";
  action: string;
  messageId: string;
  timestamp: string;
  subStatus: "SUCCESS" | "ERROR";
  /** Why the flow's own check made the step an ERROR (judge.ts). */
  findings?: string[];
  payloads: { payloadId: string; response: unknown }[];
}

export type StepStatus = "COMPLETE" | "LISTENING" | "RESPONDING" | "WAITING" | "INPUT-REQUIRED" | "PROCESSING" | "WAITING-SUBMISSION";

export interface MappedStep {
  status: StepStatus;
  actionId: string;
  owner: "BAP" | "BPP";
  actionType: string;
  input?: unknown;
  payloads?: ReducedApiData;
  index: number;
  description?: string;
  unsolicited: boolean;
  pairActionId: string | null;
  expect?: boolean;
  missedStep?: boolean;
  label?: string;
  repeat?: number;
}

export interface FlowMap {
  sequence: MappedStep[];
  missedSteps: MappedStep[];
  extraSteps: MappedStep[];
  reference_data: Record<string, unknown>;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** SUCCESS for an ACK, or for an FD answer that carries no error. */
export function checkAnswer(response: unknown): "SUCCESS" | "ERROR" {
  if (!isObj(response)) return "ERROR";
  const ack = isObj(response["message"]) && isObj(response["message"]["ack"]) ? response["message"]["ack"]["status"] : undefined;
  if (ack === "ACK") return "SUCCESS";
  if (ack === "NACK" || isObj(response["error"])) return "ERROR";
  return isObj(response["message"]) ? "SUCCESS" : "ERROR";
}

/** reduce-history.ts: one entry per (action, messageId), its payloads collected. */
export function reduceApiDataList(list: ApiData[]): ReducedApiData[] {
  const map = new Map<string, ReducedApiData>();
  for (const item of list) {
    const key = `${item.action}|${item.messageId}`;
    const found = map.get(key);
    const subStatus = item.judged?.subStatus ?? checkAnswer(item.response);
    const findings = item.judged?.findings ?? [];
    if (found) {
      found.payloads.push({ payloadId: item.payloadId, response: item.response });
      if (subStatus === "ERROR") found.subStatus = "ERROR";
      if (findings.length) found.findings = [...(found.findings ?? []), ...findings];
    } else map.set(key, { entryType: "API", action: item.action, messageId: item.messageId, timestamp: item.timestamp, subStatus, ...(findings.length ? { findings } : {}), payloads: [{ payloadId: item.payloadId, response: item.response }] });
  }
  return [...map.values()];
}

const deriveOwner = (action: string): "BAP" | "BPP" => (action.startsWith("on_") ? "BPP" : "BAP");

/** pending-step.ts, for steps that are neither forms nor carry inputs. */
export function buildPendingStep(step: SequenceStep, index: number, isImmediateNext: boolean, subscriberType: "BAP" | "BPP", flowStatus: FlowStatus): MappedStep[] {
  const base: MappedStep = {
    status: isImmediateNext ? "LISTENING" : "WAITING",
    actionId: step.key,
    owner: step.owner,
    actionType: step.type,
    index,
    unsolicited: step.unsolicited,
    pairActionId: step.pair,
    ...(step.description !== undefined ? { description: step.description } : {}),
    ...(step.expect !== undefined ? { expect: step.expect } : {}),
    ...(step.label !== undefined ? { label: step.label } : {}),
    repeat: 1,
  };
  if (!isImmediateNext) return [{ ...base, status: "WAITING" }];
  if (subscriberType === step.owner) return [base];
  if (step.unsolicited) return [{ ...base, status: flowStatus === "AVAILABLE" ? "INPUT-REQUIRED" : "RESPONDING", input: [] }];
  return [{ ...base, status: "RESPONDING" }];
}

const findStepInFlow = (action: string, seq: SequenceStep[], start: number) => {
  for (let i = start; i < seq.length; i++) if (seq[i]!.type === action) return i;
  return -1;
};

/** flow-map-builder.ts: the FlowMap for a transaction. */
export function buildFlowMap(tx: TransactionCache, flow: Flow, flowStatus: FlowStatus): FlowMap {
  const seq = flow.sequence;
  const out: FlowMap = { sequence: [], missedSteps: [], extraSteps: [], reference_data: {} };
  let cursor = 0;
  const list = reduceApiDataList(tx.apiList).sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  for (const api of list) {
    // sequence resolver
    if (cursor < seq.length && seq[cursor]!.type === api.action) {
      const s = seq[cursor]!;
      out.sequence.push({ status: "COMPLETE", actionId: s.key, owner: s.owner, actionType: s.type, payloads: api, index: cursor, unsolicited: s.unsolicited, pairActionId: s.pair, ...(s.description !== undefined ? { description: s.description } : {}), ...(s.label !== undefined ? { label: s.label } : {}) });
      cursor++;
      continue;
    }
    // missed resolver
    const missed = (index: number, description: string): MappedStep => ({ status: "COMPLETE", actionId: api.action, owner: deriveOwner(api.action), actionType: api.action, index, unsolicited: false, pairActionId: null, description, missedStep: true, payloads: api });
    if (cursor >= seq.length) {
      out.missedSteps.push(missed(-1, "action beyond flow sequence"));
      continue;
    }
    const future = findStepInFlow(api.action, seq, cursor);
    out.missedSteps.push(future !== -1 ? missed(future, `action executed out of order - expected at step ${future}, but step ${cursor} not completed`) : missed(-1, "action not found in flow sequence"));
  }
  for (let i = cursor; i < seq.length; i++) out.sequence.push(...buildPendingStep(seq[i]!, i, i === cursor, tx.subscriberType, flowStatus));
  return out;
}

const ACTIONABLE = new Set<StepStatus>(["LISTENING", "RESPONDING", "INPUT-REQUIRED", "WAITING-SUBMISSION"]);
export const DISPATCH = new Set<StepStatus>(["RESPONDING", "INPUT-REQUIRED", "WAITING-SUBMISSION"]);

/** flow-mapper.ts getNextActions: the strict sequence's next actionable step. */
export const nextStep = (map: FlowMap) => map.sequence.find((s) => ACTIONABLE.has(s.status));
