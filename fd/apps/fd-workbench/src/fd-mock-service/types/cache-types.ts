/** The records the flows keep in Redis (the mock service's types/cache-types.ts): a transaction and its apiList, and the flow's status. */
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
