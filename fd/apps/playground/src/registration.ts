/**
 * The participants registered with the workbench's Registry: kept in the state directory and in the
 * in-memory Registry. The workbench's own subscriber ids are reserved: no participant may register,
 * replace or delete them.
 */
import type { JsonObject, MemoryRegistry } from "@ondc-fd/fd-edge";
import type { Declaration } from "@ondc-fd/fd-certification";
import { publicKeyObject } from "@ondc-fd/fd-wire";
import type { Participant, StateDir } from "./state.ts";
import { loadParticipants, saveParticipants } from "./state.ts";

export class ReservedIdError extends Error {}

/** Problems with a participant's declaration (the certification service's check). */
export type DeclarationCheck = (declaration: unknown, subscriberId: string, role: "INVESTOR_APP" | "DEPOSIT_ISSUER") => string[];

export interface RegistrationOptions {
  state: StateDir;
  registry: MemoryRegistry;
  /** The workbench's own subscriber ids. */
  reserved: Set<string>;
  /** The spec's action groups, which `actionGroups` must be some of. */
  actionGroups: Set<string>;
  declarationProblems: DeclarationCheck;
}

export class ParticipantDirectory {
  private readonly o: RegistrationOptions;
  private participants: Participant[];

  constructor(o: RegistrationOptions) {
    this.o = o;
    this.participants = loadParticipants(o.state).filter((p) => !o.reserved.has(p.subscriber_id));
    for (const p of this.participants) o.registry.put(p);
  }

  /** The registered participants (a fresh array each time one changes). */
  list = (): Participant[] => this.participants;

  find(id: string): Participant | undefined {
    return this.participants.find((p) => p.subscriber_id === id);
  }

  isReserved(id: string): boolean {
    return this.o.reserved.has(id);
  }

  /** Registers (or replaces) `p`. Throws ReservedIdError for the workbench's ids, or on a malformed key. */
  register = (p: Participant): void => {
    if (this.o.reserved.has(p.subscriber_id)) throw new ReservedIdError(`${p.subscriber_id} is the workbench's own subscriber id`);
    publicKeyObject(p.signing_public_key); // throws on a malformed key
    this.participants = [...this.participants.filter((x) => x.subscriber_id !== p.subscriber_id), p];
    saveParticipants(this.o.state, this.participants);
    this.o.registry.remove(p.subscriber_id);
    this.o.registry.put(p);
  };

  /** Removes `id`; false when it is reserved. */
  remove(id: string): boolean {
    if (this.o.reserved.has(id)) return false;
    this.participants = this.participants.filter((p) => p.subscriber_id !== id);
    saveParticipants(this.o.state, this.participants);
    this.o.registry.remove(id);
    return true;
  }

  /** Registers a participant from a control-API body (also used by /control/sessions). */
  registerFromBody = (b: JsonObject): { status: number; body: JsonObject } => {
    const reply = (status: number, body: JsonObject) => ({ status, body });
    const role = b["role"];
    if (role !== "INVESTOR_APP" && role !== "DEPOSIT_ISSUER") return reply(400, { error: "role must be INVESTOR_APP or DEPOSIT_ISSUER" });
    for (const k of ["subscriber_id", "ukId", "signing_public_key", "subscriber_url"]) {
      if (typeof b[k] !== "string" || (b[k] as string).trim() === "") return reply(400, { error: `${k} is required` });
    }
    const groups = b["actionGroups"];
    const known = this.o.actionGroups;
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
  };
}
