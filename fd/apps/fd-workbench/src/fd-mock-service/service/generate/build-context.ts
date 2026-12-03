/**
 * What every investor-app builder gets: the step, what the flow carries so far, the kit to send
 * with, and the guards that say clearly what an earlier step should have produced.
 */
import { randomUUID } from "node:crypto";
import type { Exchange, JsonObject } from "@ondc-fd/fd-transport";
import type { RunTarget } from "@ondc-fd/fd-scenarios";
import type { InvestorAppMemory } from "../flows/investor-app-memory.ts";
import { FlowSender } from "./flow-sender.ts";
import type { FdScenario } from "../flows/directives.ts";
import type { FlowConfig, FlowStep } from "../../types/flow-types.ts";

export interface Build {
  t: RunTarget;
  /** What the flow has learnt so far; a builder records what it creates here. */
  c: InvestorAppMemory;
  step: FlowStep;
  /** The step's directive (empty when it has none). */
  d: FdScenario;
  /** The step's flow, when known (consent_grant grants what its later steps need). */
  flow: FlowConfig | undefined;
  /** Sends with the flow's transaction_id, the step's mutations, and records where it went. */
  k: FlowSender;
  /** Composes a request body from the spec's templates. */
  sim: RunTarget["simulator"];
  /** The body's `message`. */
  m(body: JsonObject): JsonObject;
  needApp(): string;
  needDeposit(): string;
  needDiscovered(): NonNullable<InvestorAppMemory["discovered"]>;
  needGrievance(): string;
  /** The PAN the investor app submitted for the application's first party. */
  partyPan(): string;
  /** A request on the application, at its version and bound to the quote's digest (`change` edits the message). */
  guarded(action: string, change?: (msg: JsonObject) => void, quote?: JsonObject, version?: number): Promise<Exchange>;
}

/** Builds and sends one action's request; returns the exchange. */
export type Builder = (b: Build) => Promise<Exchange>;

/** The test PAN the workbench's investor app uses for eligibility and KYC reads. */
export const PAN = "ZZZPZ9999Z";

/** A fresh id the investor app makes (`APP-WB-…`, `CNS-WB-…`). */
export const newId = (prefix: string) => `${prefix}-WB-${randomUUID().slice(0, 8).toUpperCase()}`;

export function makeBuild(t: RunTarget, c: InvestorAppMemory, step: FlowStep, tx: string, flow: FlowConfig | undefined): Build {
  const k = new FlowSender(t, tx, c, step);
  const need = <T>(v: T | undefined, what: string): T => {
    if (v === undefined) throw new Error(`${step.key}: ${what}`);
    return v;
  };
  const b: Build = {
    t,
    c,
    step,
    d: step.scenario ?? {},
    flow,
    k,
    sim: t.simulator,
    m: (body) => body["message"] as JsonObject,
    needApp: () => need(c.quote ? c.applicationId : undefined, "no application in this flow yet"),
    needDeposit: () => need(c.depositId, "no deposit booked in this flow yet"),
    needDiscovered: () => need(c.discovered, "nothing discovered in this flow yet (discovery_schemes_query first)"),
    needGrievance: () => need(c.grievanceId, "no grievance raised in this flow yet"),
    partyPan: () => need(c.pan, "no party submitted in this flow yet"),
    guarded: (action, change = () => {}, quote = c.quote!, version = c.version) => {
      const applicationId = b.needApp();
      const body = k.onApplication(action, applicationId, quote, version);
      change(b.m(body));
      return k.send(action, body, { params: { applicationId } });
    },
  };
  return b;
}
