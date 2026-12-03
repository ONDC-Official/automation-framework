/** The flow state a Beckn mock service computes for the website (`FlowMap`), as its types/mapped-flow-types.ts. */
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
