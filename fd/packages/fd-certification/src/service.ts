/**
 * fd-certification as one object: the Network Admin key, the run and certificate stores, the
 * plan, the decision, verification, appeals and go-live. Playing runs (scenarios, the pack, the
 * sweep) and judging them is the caller's (the playground's); this service only records and decides.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Verdict, PackCheck, ScenarioOutcome } from "@ondc-fd/fd-judge";
import type { RouteTable } from "@ondc-fd/fd-routes";
import type { ScenarioInfo, ScenarioNeeds } from "@ondc-fd/fd-scenarios";
import type { FdValidator } from "@ondc-fd/fd-schemas";
import { decide, goLive, newId, signatureValid, statusOf } from "./certify.ts";
import type { Current, GoLive, Status } from "./certify.ts";
import { declarationProblems } from "./declaration.ts";
import type { CertifiedRole, Declaration } from "./declaration.ts";
import { loadNetworkAdminKey } from "./keys.ts";
import type { NetworkAdminKey } from "./keys.ts";
import { buildPlan } from "./plan.ts";
import type { Plan } from "./plan.ts";
import { FileCertificateStore, FileRunStore } from "./store.ts";
import type { Appeal, CertificateStore, Run, RunStore, StoredCertificate, Waiver } from "./store.ts";

function sha256File(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

export class CertificationError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface CertificationOptions {
  /** Its own directory: the Network Admin key, runs and certificates. */
  dir: string;
  routes: RouteTable;
  validator: FdValidator;
  catalogue: ScenarioInfo[];
  needs: Record<number, ScenarioNeeds>;
  /** The participant's registered role and current declaration, or undefined when it has none. */
  participant: (subscriberId: string) => { role: CertifiedRole; declaration?: Declaration } | undefined;
  now?: () => Date;
  runs?: RunStore;
  certificates?: CertificateStore;
}

export class Certification {
  readonly key: NetworkAdminKey;
  readonly runs: RunStore;
  readonly certificates: CertificateStore;
  private readonly o: CertificationOptions;

  constructor(o: CertificationOptions) {
    this.o = o;
    this.key = loadNetworkAdminKey(join(o.dir, "key"));
    this.runs = o.runs ?? new FileRunStore(join(o.dir, "runs"));
    this.certificates = o.certificates ?? new FileCertificateStore(join(o.dir, "certificates"));
  }

  private now(): Date {
    return this.o.now ? this.o.now() : new Date();
  }

  get current(): Current {
    return { specVersion: this.o.routes.spec.version, specSha256: this.o.routes.spec.sha256, tableHash: this.o.routes.tableHash };
  }

  /** The participant and its declaration, checked; throws with what is wrong. */
  private certifiable(subscriberId: string): { role: CertifiedRole; declaration: Declaration } {
    const p = this.o.participant(subscriberId);
    if (!p) throw new CertificationError(`${subscriberId} is not a registered participant`, 404);
    if (!p.declaration) throw new CertificationError(`${subscriberId} has no capability declaration: register one (the spec's Participant object) before certifying`);
    const problems = this.declarationProblems(p.declaration, subscriberId, p.role);
    if (problems.length > 0) throw new CertificationError(`${subscriberId}'s declaration cannot be certified against: ${problems.join("; ")}`);
    return { role: p.role, declaration: p.declaration };
  }

  declarationProblems(d: unknown, subscriberId: string, role: CertifiedRole): string[] {
    return declarationProblems(d, { subscriberId, role, validator: this.o.validator, now: this.now() });
  }

  plan(subscriberId: string): Plan {
    const { role, declaration } = this.certifiable(subscriberId);
    return buildPlan(declaration, role, this.o.routes.routes, this.o.catalogue, this.o.needs);
  }

  startRun(subscriberId: string, fromSeq: number, sessionId?: string): Run {
    const { role, declaration } = this.certifiable(subscriberId);
    const open = this.runs.list(subscriberId).find((r) => r.status === "RUNNING");
    if (open) throw new CertificationError(`${subscriberId} already has a run in progress: ${open.runId}`, 409);
    const run: Run = { runId: newId("RUN", this.now()), ...(sessionId ? { sessionId } : {}), participant: subscriberId, role, status: "RUNNING", startedAt: this.now().toISOString(), fromSeq, specSha256: this.current.specSha256, tableHash: this.current.tableHash, declarationVersion: declaration.declarationVersion };
    this.runs.put(run);
    return run;
  }

  /** Adds what was played in the run (it stays RUNNING). */
  record(runId: string, played: { scenarios?: ScenarioOutcome[]; pack?: PackCheck[]; sweep?: { name: string; ok: boolean; detail: string }[] }): Run {
    const run = this.running(runId);
    if (played.scenarios) run.scenarios = [...(run.scenarios ?? []).filter((s) => !played.scenarios!.some((x) => x.number === s.number)), ...played.scenarios].sort((a, b) => a.number - b.number);
    if (played.pack) run.pack = played.pack;
    if (played.sweep) run.sweep = [...(run.sweep ?? []), ...played.sweep];
    this.runs.put(run);
    return run;
  }

  finishRun(runId: string, result: { toSeq: number; verdict: Verdict; exchanges: number; evidenceFile: string }): Run {
    const run = this.running(runId);
    Object.assign(run, { status: "FINISHED", finishedAt: this.now().toISOString(), ...result, evidenceSha256: sha256File(result.evidenceFile) });
    this.runs.put(run);
    return run;
  }

  stopRun(runId: string): Run {
    const run = this.running(runId);
    Object.assign(run, { status: "STOPPED", finishedAt: this.now().toISOString() });
    this.runs.put(run);
    return run;
  }

  private running(runId: string): Run {
    const run = this.runs.get(runId);
    if (!run) throw new CertificationError(`no run ${runId}`, 404);
    if (run.status !== "RUNNING") throw new CertificationError(`run ${runId} is ${run.status}`, 409);
    return run;
  }

  /** The Network Admin's decision on `runIds`, signed and stored (VALID or REFUSED). */
  issue(subscriberId: string, runIds: string[], waivers: Waiver[] = []): StoredCertificate {
    const { declaration } = this.certifiable(subscriberId);
    const plan = this.plan(subscriberId);
    let certificate;
    try {
      certificate = decide({ plan, declaration, runs: runIds.map((id) => this.runs.get(id)).filter((r): r is Run => r !== undefined), runIds, waivers, current: this.current, key: this.key, now: this.now() });
    } catch (e) {
      throw new CertificationError((e as Error).message);
    }
    const stored: StoredCertificate = { certificate, appeals: [] };
    this.certificates.put(stored);
    return stored;
  }

  /**
   * The certificate, whether its signature verifies, what it means now, and whether the evidence
   * of each run it cites is still the evidence it was decided on (`evidenceIntact`; a run whose
   * evidence file is missing or changed is listed).
   */
  verify(certificateId: string): { certificate: StoredCertificate["certificate"]; appeals: Appeal[]; signatureValid: boolean; status: Status; reason?: string; evidenceIntact: boolean; evidenceProblems: string[]; publicKey: string } {
    const stored = this.certificates.get(certificateId);
    if (!stored) throw new CertificationError(`no certificate ${certificateId}`, 404);
    const ok = signatureValid(stored.certificate, this.key.publicKey);
    const s = statusOf(stored.certificate, this.current, this.o.participant(stored.certificate.subscriberId)?.declaration, this.now());
    const evidenceProblems = stored.certificate.runs.flatMap((cited) => {
      const file = this.runs.get(cited.runId)?.evidenceFile;
      if (!file || !existsSync(file)) return [`${cited.runId}: its evidence file is missing`];
      return sha256File(file) === cited.evidenceSha256 ? [] : [`${cited.runId}: its evidence has changed since the decision`];
    });
    return { certificate: stored.certificate, appeals: stored.appeals, signatureValid: ok, status: ok ? s.status : "REFUSED", ...(ok ? (s.reason ? { reason: s.reason } : {}) : { reason: "the signature does not verify" }), evidenceIntact: evidenceProblems.length === 0, evidenceProblems, publicKey: this.key.publicKey };
  }

  goLive(subscriberId: string): GoLive {
    return goLive(subscriberId, this.certificates.list(subscriberId), this.key.publicKey, this.current, this.o.participant(subscriberId)?.declaration, this.now());
  }

  /** An appeal against a decision. It changes nothing by itself: an upheld appeal is followed by a new decision. */
  appeal(certificateId: string, a: { reason: string; by: string }): Appeal {
    const stored = this.certificates.get(certificateId);
    if (!stored) throw new CertificationError(`no certificate ${certificateId}`, 404);
    if (!a.reason?.trim() || !a.by?.trim()) throw new CertificationError("an appeal needs a reason and who makes it (by)");
    const appeal: Appeal = { appealId: `APL-${stored.appeals.length + 1}`, reason: a.reason, by: a.by, at: this.now().toISOString(), status: "OPEN" };
    stored.appeals.push(appeal);
    this.certificates.put(stored);
    return appeal;
  }

  resolveAppeal(certificateId: string, appealId: string, r: { decision: "UPHELD" | "DISMISSED"; by: string; note: string }): Appeal {
    const stored = this.certificates.get(certificateId);
    const appeal = stored?.appeals.find((x) => x.appealId === appealId);
    if (!stored || !appeal) throw new CertificationError(`no appeal ${appealId} on ${certificateId}`, 404);
    if (appeal.status !== "OPEN") throw new CertificationError(`appeal ${appealId} is already ${appeal.status}`, 409);
    if (r.decision !== "UPHELD" && r.decision !== "DISMISSED") throw new CertificationError("decision is UPHELD or DISMISSED");
    if (!r.by?.trim() || !r.note?.trim()) throw new CertificationError("a resolution needs who decided (by) and a note");
    appeal.status = r.decision;
    appeal.resolution = { by: r.by, at: this.now().toISOString(), note: r.note };
    this.certificates.put(stored);
    return appeal;
  }
}
