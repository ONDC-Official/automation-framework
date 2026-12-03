/** The FlowMap for a transaction (the mock's mapper/flow-map-builder.ts): the sequence resolver, then the missed resolver, then the pending steps. */
import type { FlowConfig as Flow, FlowStep as SequenceStep } from "../../../types/flow-types.ts";
import type { FlowStatus, TransactionCache } from "../../../types/cache-types.ts";
import type { FlowMap, MappedStep } from "../../../types/mapped-flow-types.ts";
import { buildPendingStep } from "./pending-step.ts";
import { reduceApiDataList } from "./reduce-history.ts";

const deriveOwner = (action: string): "BAP" | "BPP" => (action.startsWith("on_") ? "BPP" : "BAP");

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
