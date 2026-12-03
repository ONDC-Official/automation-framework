/**
 * A flow as the config service serves it (FD's build, like any domain's), with each step's
 * directive joined from the build (directives.ts).
 */
import type { FdScenario } from "../service/flows/directives.ts";

/** One step of a flow. */
export interface FlowStep {
  key: string;
  type: string;
  owner: "BAP" | "BPP";
  unsolicited: boolean;
  pair: string | null;
  description?: string;
  expect?: boolean;
  label?: string;
  repeat?: number;
  /** What this step does differently (fd/spec/flows), joined from FD's build. */
  scenario?: FdScenario;
}

export interface FlowConfig {
  id: string;
  description: string;
  sequence: FlowStep[];
  extraSequence?: FlowStep[];
  tags?: string[];
}

/** The step that answers `step` (its callback), if it has one. */
export const callbackOf = (flow: FlowConfig, step: FlowStep | undefined): FlowStep | undefined => (step?.pair ? flow.sequence.find((s) => s.key === step.pair) : undefined);

/** The request step that `step` answers, if it is a callback. */
export const requestOf = (flow: FlowConfig, step: FlowStep): FlowStep | undefined => flow.sequence.find((s) => s.pair === step.key);
