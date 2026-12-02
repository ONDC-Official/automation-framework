/**
 * Plays certification scenarios from the playground: against its own issuer (with the test
 * clock) or against a participant issuer registered with it.
 */
import type { Evidence, FdEdge, Identity, MemoryRegistry } from "@ondc-fd/fd-edge";
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import type { RunTarget } from "@ondc-fd/fd-scenarios";
import type { IssuerModel, Simulator, TestClock } from "@ondc-fd/fd-simulator";
import type { Participant } from "../state.ts";

export interface PlaygroundParts {
  edge: FdEdge;
  evidence: Evidence;
  simulator: Simulator;
  codes: ErrorCodes;
  registry: MemoryRegistry;
  clock: TestClock;
  identities: Record<"DEPOSIT_ISSUER" | "INDEX" | "INVESTOR_APP", Identity>;
  participants: () => Participant[];
  /** The playground's own issuer (FD on the Beckn workbench scripts its issuer-initiated steps). */
  issuer?: IssuerModel;
  /** The playground issuer's worked-journey PAN, which it holds a relationship for. */
  knownPan?: string;
}

/**
 * The run target for an issuer: the playground's own when `to` is absent or names it, else the
 * registered participant issuer `to`. Throwaway participants a scenario needs are put in the
 * in-memory Registry only, never saved.
 */
export function scenarioTarget(p: PlaygroundParts, to?: string): RunTarget {
  const own = p.identities.DEPOSIT_ISSUER;
  let issuer = { subscriberId: own.subscriberId, uri: own.uri };
  if (to && to !== own.subscriberId) {
    const found = p.participants().find((x) => x.subscriber_id === to);
    if (!found) throw new Error(`no registered participant ${to}`);
    if (found.role !== "DEPOSIT_ISSUER") throw new Error(`${to} is registered as ${found.role}; scenarios run against an issuer`);
    issuer = { subscriberId: found.subscriber_id, uri: found.subscriber_url! };
  }
  const isOwn = issuer.subscriberId === own.subscriberId;
  return {
    edge: p.edge,
    evidence: p.evidence,
    simulator: p.simulator,
    codes: p.codes,
    issuer,
    index: { subscriberId: p.identities.INDEX.subscriberId, uri: p.identities.INDEX.uri },
    ...(isOwn ? { clock: p.clock, ...(p.knownPan ? { knownPan: p.knownPan } : {}) } : {}),
    register: (s) => p.registry.put({ subscriber_id: s.subscriberId, ukId: s.ukId, signing_public_key: s.publicKey, subscriber_url: s.uri, type: s.role === "INVESTOR_APP" ? "BAP" : "BPP", domain: "ONDC:FIS14:FD", status: "SUBSCRIBED" }),
  };
}
