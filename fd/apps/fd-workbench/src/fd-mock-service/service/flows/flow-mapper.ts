/**
 * The flow state a Beckn mock service computes for the website (`FlowMap`), for FD: the same
 * resolver chain (sequence, then missed) and the same pending-step truth table as
 * automation-mock-playground-service (`service/flows/mapper/*`), recomputed from the
 * transaction's apiList on every read. FD flows have no forms, no extras and no step inputs, so
 * those branches never apply. The map itself is built in mapper/ (flow-map-builder.ts,
 * pending-step.ts, reduce-history.ts); this file picks the next step from it.
 */
import type { FlowMap, StepStatus } from "../../types/mapped-flow-types.ts";

const ACTIONABLE = new Set<StepStatus>(["LISTENING", "RESPONDING", "INPUT-REQUIRED", "WAITING-SUBMISSION"]);
export const DISPATCH = new Set<StepStatus>(["RESPONDING", "INPUT-REQUIRED", "WAITING-SUBMISSION"]);

/** flow-mapper.ts getNextActions: the strict sequence's next actionable step. */
export const nextStep = (map: FlowMap) => map.sequence.find((s) => ACTIONABLE.has(s.status));
