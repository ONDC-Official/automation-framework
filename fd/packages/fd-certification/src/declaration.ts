/**
 * The capability declaration a certification plan is built from: the spec's own `Participant`
 * object, as the index would publish it (`discovery_capability_read`). It is checked against the
 * schema and against what the spec's prose requires of it.
 */
import type { FdValidator } from "@ondc-fd/fd-schemas";

export type JsonObject = { [k: string]: unknown };
export type CertifiedRole = "DEPOSIT_ISSUER" | "INVESTOR_APP";

export interface Declaration extends JsonObject {
  subscriberId: string;
  role: string;
  legalName: string;
  actionGroups: string[];
  declarationVersion: string;
  declarationEffectiveFrom: string;
  capabilities?: JsonObject;
}

/** What is wrong with `d` for a participant `subscriberId` in `role`, at `now`. Empty when it can be certified against. */
export function declarationProblems(d: unknown, opts: { subscriberId: string; role: CertifiedRole; validator: FdValidator; now: Date }): string[] {
  const r = opts.validator.def("Participant", d);
  if (!r.valid) return (r.errors ?? []).slice(0, 5).map((e) => `${e.instancePath || "/"} ${e.message ?? "is invalid"}`);
  const x = d as Declaration;
  const out: string[] = [];
  if (x.subscriberId !== opts.subscriberId) out.push(`subscriberId is ${x.subscriberId}; the participant is ${opts.subscriberId}`);
  if (x.role !== opts.role) out.push(`role is ${x.role}; the participant is registered as ${opts.role}`);
  if (x.actionGroups.length === 0) out.push("actionGroups is empty: nothing to certify");
  // Participant.regulatoryLicence: "Required for DEPOSIT_ISSUER"; distributionBasis: "Required for INVESTOR_APP".
  if (opts.role === "DEPOSIT_ISSUER" && !x["regulatoryLicence"]) out.push("regulatoryLicence is required for a DEPOSIT_ISSUER");
  if (opts.role === "INVESTOR_APP" && !x["distributionBasis"]) out.push("distributionBasis is required for an INVESTOR_APP");
  const from = Date.parse(x.declarationEffectiveFrom);
  if (from > opts.now.getTime()) out.push(`the declaration takes effect only at ${x.declarationEffectiveFrom}`);
  const to = typeof x["declarationEffectiveTo"] === "string" ? Date.parse(x["declarationEffectiveTo"] as string) : undefined;
  if (to !== undefined && to <= opts.now.getTime()) out.push(`the declaration ended at ${String(x["declarationEffectiveTo"])}`);
  return out;
}
