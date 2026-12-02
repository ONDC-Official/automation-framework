/**
 * Who the workbench's investor app talks to in a flow, and the few parts of the running workbench
 * that the flow engine needs. Narrow on purpose (interface segregation): the engine and the builders
 * depend on this, not on the standalone playground's scenario wiring.
 */
import type { Evidence, FdEdge, Identity } from "@ondc-fd/fd-edge";
import type { Role } from "@ondc-fd/fd-routes";
import type { Counterparty, Endpoint } from "@ondc-fd/fd-scenarios";
import type { IssuerModel, Simulator } from "@ondc-fd/fd-simulator";
import type { Participant } from "../state.ts";

/** The parts of the running workbench the flow engine uses. */
export interface WorkbenchParts {
  edge: FdEdge;
  evidence: Evidence;
  simulator: Simulator;
  identities: Record<Role, Identity>;
  /** The workbench's own bank. */
  issuer?: IssuerModel;
  /** Participants registered with the workbench's Registry. */
  participants: () => Participant[];
}

/**
 * The counterparty for the workbench's investor app: the workbench's own issuer, or the registered
 * participant issuer `to`; discovery always goes to the workbench's index.
 */
export function counterpartyFor(p: WorkbenchParts, to?: string): Counterparty {
  const own = p.identities.DEPOSIT_ISSUER;
  let issuer: Endpoint = { subscriberId: own.subscriberId, uri: own.uri };
  if (to && to !== own.subscriberId) {
    const found = p.participants().find((x) => x.subscriber_id === to);
    if (!found) throw new Error(`no registered participant ${to}`);
    if (found.role !== "DEPOSIT_ISSUER") throw new Error(`${to} is registered as ${found.role}; scenarios run against an issuer`);
    issuer = { subscriberId: found.subscriber_id, uri: found.subscriber_url! };
  }
  return { edge: p.edge, evidence: p.evidence, simulator: p.simulator, issuer, index: { subscriberId: p.identities.INDEX.subscriberId, uri: p.identities.INDEX.uri } };
}
