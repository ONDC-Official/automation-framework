/**
 * The decision, its signature, and what a certificate means later.
 *
 * VALID only when all of these hold, otherwise REFUSED with every reason:
 *   - at least one run is named, and each is this participant's, FINISHED, and made under the
 *     current spec, route table and declaration version
 *   - no check failed in any of them (a failed check is a finding, and findings are not waivable)
 *   - every required plan item is met in some run, or waived by the Network Admin
 *
 * Both decisions are signed (Ed25519 by the Network Admin key, over the RFC 8785 JCS of the
 * certificate without its signature), so a refusal is as verifiable as a pass.
 *
 * Afterwards a VALID certificate LAPSES when the spec, the route table or the participant's
 * declaration version changes. Go-live follows the participant's latest certificate: a newer
 * REFUSED decision supersedes an older VALID one, because it describes the participant as it is now.
 */
import { createHash, randomBytes } from "node:crypto";
import { jcs } from "@ondc-fd/fd-calculations";
import { signBytes, verifyBytes } from "@ondc-fd/fd-signing";
import type { Declaration } from "./declaration.ts";
import { keyIdOf } from "./keys.ts";
import type { NetworkAdminKey } from "./keys.ts";
import type { Plan } from "./plan.ts";
import type { Certificate, CertificateItem, CitedRun, Run, StoredCertificate, Waiver } from "./store.ts";

/** SHA-256 hex of the declaration's JCS. */
export function declarationDigest(d: Declaration): string {
  return createHash("sha256").update(jcs(d), "utf8").digest("hex");
}

export interface Current {
  specVersion: string;
  specSha256: string;
  tableHash: string;
}

export class WaiverError extends Error {}

export function newId(prefix: string, now: Date): string {
  return `${prefix}-${now.toISOString().slice(0, 10).replace(/-/g, "")}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

/** The bytes a certificate's signature covers. */
export function signedBytes(c: Omit<Certificate, "signature"> | Certificate): Buffer {
  const { signature: _omit, ...rest } = c as Certificate;
  return Buffer.from(jcs(rest), "utf8");
}

export function decide(input: { plan: Plan; declaration: Declaration; runs: Run[]; runIds: string[]; waivers: Waiver[]; current: Current; key: NetworkAdminKey; now: Date }): Certificate {
  const { plan, declaration, runs, current } = input;
  const reasons: string[] = [];
  const findings: string[] = [];

  // Waivers: only for a required item of this plan.
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  for (const w of input.waivers) {
    const item = byId.get(w.item);
    if (!item) throw new WaiverError(`waiver for ${w.item}: no such item in the plan`);
    if (item.requirement !== "required") throw new WaiverError(`waiver for ${w.item}: it is ${item.requirement}, not required`);
    if (!w.reason?.trim() || !w.grantedBy?.trim()) throw new WaiverError(`waiver for ${w.item}: a reason and grantedBy are required`);
  }
  const waived = new Map(input.waivers.map((w) => [w.item, w]));

  if (input.runIds.length === 0) reasons.push("no run was named");
  for (const id of input.runIds) {
    const r = runs.find((x) => x.runId === id);
    if (!r) {
      reasons.push(`run ${id} does not exist`);
      continue;
    }
    if (r.participant !== plan.participant) reasons.push(`run ${id} is ${r.participant}'s, not ${plan.participant}'s`);
    if (r.status !== "FINISHED") reasons.push(`run ${id} is ${r.status}, not FINISHED`);
    if (r.specSha256 !== current.specSha256 || r.tableHash !== current.tableHash) reasons.push(`run ${id} was made under another spec or route table`);
    if (r.declarationVersion !== declaration.declarationVersion) reasons.push(`run ${id} was made under declaration ${r.declarationVersion}; the current one is ${declaration.declarationVersion}`);
    if (r.status === "FINISHED" && !r.evidenceSha256) reasons.push(`run ${id} has no evidence digest`);
    for (const c of r.verdict?.checks ?? []) {
      if (c.outcome === "fail") findings.push(`${id} · ${c.title}: ${c.items[0]?.message ?? c.summary}`);
    }
  }
  const used = runs.filter((r) => input.runIds.includes(r.runId) && r.participant === plan.participant);
  if (findings.length > 0) reasons.push(`${findings.length} failed ${findings.length === 1 ? "check" : "checks"} in the runs`);

  const exercised = [...new Set(used.flatMap((r) => r.verdict?.coverage.exercised ?? []))].sort();
  const items: CertificateItem[] = plan.items.map((i) => {
    if (i.requirement === "excluded") return { id: i.id, requirement: i.requirement, outcome: "excluded", detail: i.note };
    const met = metIn(i.id, used, exercised);
    if (i.requirement === "when-seen") return { id: i.id, requirement: i.requirement, outcome: met.ok ? "seen" : "not-seen", detail: i.note };
    if (met.ok) return { id: i.id, requirement: i.requirement, outcome: "met", detail: met.detail };
    const w = waived.get(i.id);
    if (w) return { id: i.id, requirement: i.requirement, outcome: "waived", detail: `waived by ${w.grantedBy}: ${w.reason}` };
    return { id: i.id, requirement: i.requirement, outcome: "unmet", detail: met.detail };
  });
  const unmet = items.filter((i) => i.outcome === "unmet");
  if (unmet.length > 0) reasons.push(`${unmet.length} required ${unmet.length === 1 ? "item is" : "items are"} unmet: ${unmet.map((i) => i.id).join(", ")}`);

  const required = plan.items.filter((i) => i.kind === "action" && i.requirement === "required").map((i) => i.id.slice("action:".length));
  const body: Omit<Certificate, "signature"> = {
    certificateId: newId("FDC", input.now),
    subscriberId: plan.participant,
    role: plan.role,
    domain: "ONDC:FIS14:FD",
    version: current.specVersion,
    specSha256: current.specSha256,
    tableHash: current.tableHash,
    declaration: {
      version: declaration.declarationVersion,
      effectiveFrom: declaration.declarationEffectiveFrom,
      ...(typeof declaration["declarationEffectiveTo"] === "string" ? { effectiveTo: declaration["declarationEffectiveTo"] as string } : {}),
      actionGroups: plan.actionGroups,
      digest: declarationDigest(declaration),
    },
    runs: input.runIds.map((id): CitedRun => {
      const r = used.find((x) => x.runId === id);
      return { runId: id, fromSeq: r?.fromSeq ?? 0, toSeq: r?.toSeq ?? 0, exchanges: r?.exchanges ?? 0, evidenceSha256: r?.evidenceSha256 ?? "" };
    }),
    coverage: { required, exercised: exercised.filter((a) => required.includes(a)) },
    items,
    findings,
    waivers: input.waivers.map((w) => ({ item: w.item, reason: w.reason, grantedBy: w.grantedBy })),
    verdict: reasons.length === 0 ? "VALID" : "REFUSED",
    reasons,
    issuedAt: input.now.toISOString(),
    signer: { keyId: input.key.keyId },
  };
  return { ...body, signature: signBytes(signedBytes(body), input.key.privateKey) };
}

/** Whether a plan item was met in `runs`. */
function metIn(id: string, runs: Run[], exercised: string[]): { ok: boolean; detail: string } {
  const [kind, ref] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
  if (kind === "action") return exercised.includes(ref) ? { ok: true, detail: "exercised" } : { ok: false, detail: "not exercised in any run" };
  if (kind === "scenario") {
    const all = runs.flatMap((r) => (r.scenarios ?? []).filter((s) => String(s.number) === ref).map((s) => ({ r, s })));
    const pass = all.find((x) => x.s.outcome === "pass");
    if (pass) return { ok: true, detail: `passed in ${pass.r.runId}` };
    const last = all.at(-1);
    if (!last) return { ok: false, detail: "not run" };
    return { ok: false, detail: last.s.outcome === "skipped" ? "skipped" : `failed: ${last.s.steps?.find((x) => !x.ok)?.detail ?? "failed"}` };
  }
  const all = runs.flatMap((r) => (r.pack ?? []).filter((c) => c.id === ref).map((c) => ({ r, c })));
  const pass = all.find((x) => x.c.outcome === "pass");
  if (pass) return { ok: true, detail: `passed in ${pass.r.runId}` };
  const last = all.at(-1);
  return last ? { ok: false, detail: `failed: ${last.c.steps?.find((x) => !x.ok)?.detail ?? "failed"}` } : { ok: false, detail: "the pack was not run" };
}

/** Whether `c` carries a good Network Admin signature from `publicKey`. */
export function signatureValid(c: Certificate, publicKey: string): boolean {
  if (c.signer?.keyId !== keyIdOf(publicKey) || typeof c.signature !== "string") return false;
  try {
    return verifyBytes(signedBytes(c), c.signature, publicKey);
  } catch {
    return false;
  }
}

export type Status = "VALID" | "REFUSED" | "LAPSED";

/**
 * What a certificate means now: REFUSED stays so; VALID lapses on a spec, table or declaration
 * change (a new version, or the same version with other content), or once the declaration's
 * declarationEffectiveTo has passed.
 */
export function statusOf(c: Certificate, current: Current, declaration: Declaration | undefined, now: Date = new Date()): { status: Status; reason?: string } {
  if (c.verdict === "REFUSED") return { status: "REFUSED", reason: c.reasons.join("; ") };
  if (c.specSha256 !== current.specSha256) return { status: "LAPSED", reason: "the spec has changed since it was issued" };
  if (c.tableHash !== current.tableHash) return { status: "LAPSED", reason: "the route table has changed since it was issued" };
  if (!declaration) return { status: "LAPSED", reason: "the participant no longer has a capability declaration" };
  if (declaration.declarationVersion !== c.declaration.version) return { status: "LAPSED", reason: `the declaration is now version ${declaration.declarationVersion}; the certificate is for ${c.declaration.version}` };
  if (declarationDigest(declaration) !== c.declaration.digest) return { status: "LAPSED", reason: `declaration ${c.declaration.version} has changed without a new version` };
  const to = typeof declaration["declarationEffectiveTo"] === "string" ? Date.parse(declaration["declarationEffectiveTo"] as string) : undefined;
  if (to !== undefined && to <= now.getTime()) return { status: "LAPSED", reason: `the declaration ended at ${String(declaration["declarationEffectiveTo"])}` };
  return { status: "VALID" };
}

export interface GoLive {
  subscriberId: string;
  allowed: boolean;
  status: Status | "NONE";
  certificateId?: string;
  issuedAt?: string;
  reason: string;
}

/** Whether `subscriberId` may go live: its latest certificate verifies and is VALID now. */
export function goLive(subscriberId: string, certs: StoredCertificate[], publicKey: string, current: Current, declaration: Declaration | undefined, now: Date = new Date()): GoLive {
  const latest = certs.filter((x) => x.certificate.subscriberId === subscriberId).sort((a, b) => a.certificate.issuedAt.localeCompare(b.certificate.issuedAt)).at(-1)?.certificate;
  if (!latest) return { subscriberId, allowed: false, status: "NONE", reason: "no certificate has been issued" };
  const at = { certificateId: latest.certificateId, issuedAt: latest.issuedAt };
  if (!signatureValid(latest, publicKey)) return { subscriberId, allowed: false, status: "REFUSED", ...at, reason: "the certificate's signature does not verify" };
  const s = statusOf(latest, current, declaration, now);
  return { subscriberId, allowed: s.status === "VALID", status: s.status, ...at, reason: s.status === "VALID" ? "certified" : (s.reason ?? s.status) };
}
