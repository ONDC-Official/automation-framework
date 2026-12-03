/**
 * The FD workbench's mock Registry (the real ONDC Registry later, by URL, when its team supports FD):
 * the workbench's own records, and the participants registered with it, kept in the state directory.
 * Its lookup (`POST /registry/v2.0/lookup`) answers as the ONDC Registry's `v2.0/lookup` does: an
 * array of records for a subscriber_id (and ukId).
 */
import type { JsonObject, RegistryRecord } from "@ondc-fd/fd-transport";
import { MemoryRegistry } from "@ondc-fd/fd-transport";
import type { Route } from "@ondc-fd/fd-routes";
import type { Declaration } from "@ondc-fd/fd-certification";
import { publicKeyObject } from "@ondc-fd/fd-signing";
import type { Participant, StateDir } from "../state/state-dir.ts";
import { loadParticipants, saveParticipants } from "../state/state-dir.ts";

/** A registration that names one of the workbench's own subscriber ids. */
export class ReservedIdError extends Error {}

export interface ParticipantRegistryOptions {
  state: StateDir;
  /** The workbench's own records: always present, and their subscriber ids reserved. */
  own: RegistryRecord[];
  routes: Route[];
  /** Problems with a participant's declaration (certification's), [] when it is sound. */
  declarationProblems: (declaration: unknown, subscriberId: string, role: string) => string[];
}

export class ParticipantRegistry {
  /** The in-process Registry the transport verifies signatures against (also takes throwaway participants a scenario needs). */
  readonly records = new MemoryRegistry();
  private readonly o: ParticipantRegistryOptions;
  /** The workbench's own subscriber ids are reserved: no participant may register, replace or delete them. */
  private readonly reserved: Set<string>;
  private participants: Participant[];

  constructor(o: ParticipantRegistryOptions) {
    this.o = o;
    for (const r of o.own) this.records.put(r);
    this.reserved = new Set(o.own.map((r) => r.subscriber_id));
    this.participants = loadParticipants(o.state).filter((p) => !this.reserved.has(p.subscriber_id));
    for (const p of this.participants) this.records.put(p);
  }

  /** The registered participants (not the workbench's own). */
  list(): Participant[] {
    return this.participants;
  }

  isReserved(subscriberId: string): boolean {
    return this.reserved.has(subscriberId);
  }

  register(p: Participant): void {
    if (this.reserved.has(p.subscriber_id)) throw new ReservedIdError(`${p.subscriber_id} is the workbench's own subscriber id`);
    publicKeyObject(p.signing_public_key); // throws on a malformed key
    this.participants = [...this.participants.filter((x) => x.subscriber_id !== p.subscriber_id), p];
    saveParticipants(this.o.state, this.participants);
    this.records.remove(p.subscriber_id);
    this.records.put(p);
  }

  /** Removes a registered participant (never one of the workbench's own: check `isReserved` first). */
  remove(subscriberId: string): void {
    this.participants = this.participants.filter((p) => p.subscriber_id !== subscriberId);
    saveParticipants(this.o.state, this.participants);
    this.records.remove(subscriberId);
  }

  /** `v2.0/lookup`: every record for this subscriber (and key, when given). */
  lookup(subscriberId: string | undefined, ukId: string | undefined): RegistryRecord[] {
    return this.records.all().filter((r) => r.subscriber_id === subscriberId && (ukId === undefined || r.ukId === ukId));
  }

  /** Registers a participant from a control-API body (also used by /control/sessions). */
  registerFromBody(b: JsonObject): { status: number; body: JsonObject } {
    const reply = (status: number, body: JsonObject) => ({ status, body });
    const role = b["role"];
    if (role !== "INVESTOR_APP" && role !== "DEPOSIT_ISSUER") return reply(400, { error: "role must be INVESTOR_APP or DEPOSIT_ISSUER" });
    for (const k of ["subscriber_id", "ukId", "signing_public_key", "subscriber_url"]) {
      if (typeof b[k] !== "string" || (b[k] as string).trim() === "") return reply(400, { error: `${k} is required` });
    }
    const groups = b["actionGroups"];
    const known = new Set(this.o.routes.map((r) => r.actionGroup));
    if (groups !== undefined && (!Array.isArray(groups) || groups.some((g) => typeof g !== "string" || !known.has(g)))) {
      return reply(400, { error: `actionGroups must be a list of ${[...known].sort().join(", ")}` });
    }
    const declaration = b["declaration"];
    if (declaration !== undefined) {
      const problems = this.o.declarationProblems(declaration, String(b["subscriber_id"]), role);
      if (problems.length > 0) return reply(400, { error: `declaration: ${problems.join("; ")}` });
      const declared = [...new Set((declaration as Declaration).actionGroups)].sort();
      if (Array.isArray(groups) && JSON.stringify([...new Set(groups as string[])].sort()) !== JSON.stringify(declared)) return reply(400, { error: "actionGroups differs from the declaration's: give one or the other" });
    }
    const groupList = declaration !== undefined ? (declaration as Declaration).actionGroups : Array.isArray(groups) ? (groups as string[]) : [];
    const p: Participant = {
      ...(groupList.length > 0 ? { actionGroups: [...new Set(groupList)].sort() } : {}),
      ...(declaration !== undefined ? { declaration: declaration as Declaration } : {}),
      subscriber_id: String(b["subscriber_id"]),
      ukId: String(b["ukId"]),
      signing_public_key: String(b["signing_public_key"]),
      subscriber_url: String(b["subscriber_url"]).replace(/\/+$/, ""),
      role,
      type: role === "INVESTOR_APP" ? "BAP" : "BPP",
      domain: "ONDC:FIS14:FD",
      status: "SUBSCRIBED",
    };
    try {
      this.register(p);
    } catch (e) {
      if (e instanceof ReservedIdError) return reply(400, { error: e.message });
      return reply(400, { error: `signing_public_key: ${(e as Error).message}` });
    }
    const warning = p.subscriber_url!.startsWith("https://") ? undefined : "subscriber_url is not https://: every bap_uri / bpp_uri must be HTTPS, so messages naming it will fail the schema";
    return reply(200, { registered: p as unknown as JsonObject, ...(warning ? { warning } : {}) });
  }
}
