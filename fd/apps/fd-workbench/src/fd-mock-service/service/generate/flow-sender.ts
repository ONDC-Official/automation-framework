/**
 * The kit every investor-app builder sends with: each message carries the flow's transaction_id,
 * the step's own action gets the step's mutations before it is signed, and where each action went
 * is kept for a `retry`.
 */
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { RunTarget } from "@ondc-fd/fd-scenarios";
import { Kit } from "@ondc-fd/fd-scenarios";
import type { FlowStep } from "../../types/flow-types.ts";
import { obj } from "../../../utils/json.ts";
import { applyMutations } from "../flows/directives.ts";
import type { InvestorAppMemory } from "../flows/investor-app-memory.ts";

/**
 * The journey's builders, every message carrying the flow's transaction_id. The step's own action
 * gets the step's mutations before it is signed; where each action went is kept for a `retry`.
 */
export class FlowSender extends Kit {
  private readonly tx: string;
  private readonly c: InvestorAppMemory;
  private readonly step: FlowStep;
  constructor(t: RunTarget, tx: string, c: InvestorAppMemory, step: FlowStep) {
    super(t, t.evidence.since(0).at(-1)?.seq ?? 0);
    this.tx = tx;
    this.c = c;
    this.step = step;
  }
  override send(action: string, body: JsonObject, opts: Parameters<Kit["send"]>[2] = {}) {
    if (Object.keys(body).length > 0) body["context"] = { ...obj(body["context"]), transaction_id: this.tx };
    if (action === this.step.type && !opts.edit) applyMutations(body, this.step.scenario?.mutate);
    this.c.sentTo[action] = { ...(opts.params ?? {}) };
    return super.send(action, body, opts);
  }
}
