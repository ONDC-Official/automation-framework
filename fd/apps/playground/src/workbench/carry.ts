/**
 * What the investor-app side carries through a flow's transaction (the quote, the application and
 * its version, consents, the booked deposit, …), how each exchange updates it, and the kit every
 * investor-app builder sends with.
 */
import type { Exchange, JsonObject } from "@ondc-fd/fd-edge";
import type { RunTarget } from "@ondc-fd/fd-scenarios";
import { Kit } from "@ondc-fd/fd-scenarios";
import { applyMutations } from "./directives.ts";
import type { FlowStep } from "./flow.ts";
import { isObj, obj, parse } from "./json.ts";

/** What the investor-app side has learnt in a flow's transaction. */
export interface Carry {
  quote?: JsonObject;
  /** The quote a re-quote replaced. */
  previousQuote?: JsonObject;
  applicationId?: string;
  version: number;
  consents: Record<string, string>;
  depositId?: string;
  /** The booked deposit, as the issuer stated it. */
  deposit?: JsonObject;
  /** The application as last stated (its resume token, state, deadline and parties). */
  application?: JsonObject;
  /** From discovery: a scheme and rate card the index listed, and the issuer that offers them. */
  discovered?: { schemeId: string; rateCardId: string; issuerSubscriberId: string };
  documentIds: string[];
  /** The PAN the investor app submitted for the application's first party (the issuer states it masked). */
  pan?: string;
  servicingRequestId?: string;
  grievanceId?: string;
  /** action → the path parameters it was last sent with (a `retry` sends it again to the same place). */
  sentTo: Record<string, Record<string, string>>;
}

export const newCarry = (): Carry => ({ version: 1, consents: {}, documentIds: [], sentTo: {} });

/**
 * What an exchange teaches the investor-app side: the application's version (the highest seen,
 * so an older snapshot arriving late never wins, scenario 38) and the booked deposit.
 */
export function learn(c: Carry, e: Exchange, asInvestorApp: boolean): void {
  const inbound = asInvestorApp ? e.direction === "in" : e.direction === "out";
  const m = inbound ? obj(parse(e.requestBody)["message"]) : obj(parse(e.responseBody)["message"]);
  const app = obj(m["application"]);
  if (c.applicationId && app["applicationId"] !== undefined && app["applicationId"] !== c.applicationId) return;
  if (typeof app["version"] === "number" && app["version"] >= c.version) {
    c.version = app["version"];
    c.application = structuredClone(app);
  }
  if (isObj(m["deposit"]) && typeof m["deposit"]["depositId"] === "string") {
    c.depositId = m["deposit"]["depositId"];
    c.deposit = structuredClone(m["deposit"]);
  }
}

/**
 * The journey's builders, every message carrying the flow's transaction_id. The step's own action
 * gets the step's mutations before it is signed; where each action went is kept for a `retry`.
 */
export class FlowKit extends Kit {
  private readonly tx: string;
  private readonly c: Carry;
  private readonly step: FlowStep;
  constructor(t: RunTarget, tx: string, c: Carry, step: FlowStep) {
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
