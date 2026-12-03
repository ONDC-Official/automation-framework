/** A step not reached yet, and what the website shows for it (the mock's mapper/pending-step.ts truth table). */
import type { FlowStep as SequenceStep } from "../../../types/flow-types.ts";
import type { FlowStatus } from "../../../types/cache-types.ts";
import type { MappedStep } from "../../../types/mapped-flow-types.ts";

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
