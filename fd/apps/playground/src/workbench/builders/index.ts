/**
 * The investor app's builders, one file per action group of the spec (`x-fd-action-group`):
 *
 *   discovery.ts   DISCOVERY   queries to the index
 *   booking.ts     BOOKING     quotes, consents, the application, KYC, payment
 *   servicing.ts   SERVICING   portfolio, deposit reads, servicing requests
 *   documents.ts   DOCUMENTS   the deposit's documents
 *   grievance.ts   GRIEVANCE   grievances, the SLA escalation webhook
 *
 * Adding an action the investor app sends: one entry, named after the action, in its group's file.
 * A test checks every action the spec has the investor app send has a builder, in its group's file.
 * A `retry` directive is played here for every action (the same message again), so no builder
 * handles it.
 */
import type { Exchange } from "@ondc-fd/fd-edge";
import type { Counterparty } from "@ondc-fd/fd-scenarios";
import type { Carry } from "../carry.ts";
import type { FlowConfig, FlowStep } from "../flow.ts";
import { parse } from "../json.ts";
import { booking } from "./booking.ts";
import type { Builder } from "./context.ts";
import { makeBuild } from "./context.ts";
import { discovery } from "./discovery.ts";
import { documents } from "./documents.ts";
import { grievance } from "./grievance.ts";
import { servicing } from "./servicing.ts";

/** Action group → its builders. */
export const BUILDER_GROUPS: Record<string, Record<string, Builder>> = { DISCOVERY: discovery, BOOKING: booking, SERVICING: servicing, DOCUMENTS: documents, GRIEVANCE: grievance };

const BUILDERS: Record<string, Builder> = {};
for (const [group, builders] of Object.entries(BUILDER_GROUPS)) {
  for (const [action, build] of Object.entries(builders)) {
    if (BUILDERS[action]) throw new Error(`two builders for ${action} (the second in ${group})`);
    BUILDERS[action] = build;
  }
}

/**
 * Sends the BAP-owned step `step` in transaction `tx`, as the investor app of `t`. `flow` is the
 * step's flow: consent_grant grants the consents its later steps need.
 */
export async function sendInvestorStep(t: Counterparty, c: Carry, step: FlowStep, tx: string, flow?: FlowConfig): Promise<Exchange> {
  const b = makeBuild(t, c, step, tx, flow);

  // The same request again, the same message_id and bytes, to the same place (scenario 35).
  if (b.d.retry) {
    const first = t.evidence.since(0).filter((x) => x.direction === "out" && x.action === step.type && x.transactionId === tx).at(-1);
    const params = c.sentTo[step.type];
    if (!first || !params) throw new Error(`${step.key}: no ${step.type} in this flow to send again`);
    const original = parse(first.requestBody);
    return b.k.send(step.type, structuredClone(original), { params, edit: { label: "replay: the same message_id and bytes", apply: (body) => Object.assign(body, structuredClone(original)) } });
  }

  const build = BUILDERS[step.type];
  if (!build) throw new Error(`the investor app has no builder for ${step.type}`);
  return build(b);
}
