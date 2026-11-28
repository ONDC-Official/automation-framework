/**
 * Runs and certificates, kept as one JSON file per record. Stores are interfaces (ADR 0001,
 * option A): this file-backed one survives a restart; a hosted workbench can put Mongo behind
 * the same shape.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PackCheck, ScenarioOutcome, Verdict } from "@ondc-fd/fd-judge";
import type { CertifiedRole } from "./declaration.ts";

export type RunStatus = "RUNNING" | "FINISHED" | "STOPPED";

/** One certification run: a window of the evidence, what was played in it, and its verdict. */
export interface Run {
  runId: string;
  /** The website session the run was started from, when there is one. */
  sessionId?: string;
  participant: string;
  role: CertifiedRole;
  status: RunStatus;
  startedAt: string;
  finishedAt?: string;
  /** The evidence window: exchanges with seq > fromSeq and ≤ toSeq. */
  fromSeq: number;
  toSeq?: number;
  /** The spec and route table the run was made under; a certificate needs the current ones. */
  specSha256: string;
  tableHash: string;
  /** The declaration version the run was made under. */
  declarationVersion: string;
  scenarios?: ScenarioOutcome[];
  pack?: PackCheck[];
  /** The coverage journey's steps (sweep), when one was run. */
  sweep?: { name: string; ok: boolean; detail: string }[];
  verdict?: Verdict;
  /** Exchanges in the window, the masked evidence file they were written to, and its SHA-256. */
  exchanges?: number;
  evidenceFile?: string;
  evidenceSha256?: string;
}

/** A run as a certificate cites it: enough to find its evidence and tell if it was changed. */
export interface CitedRun {
  runId: string;
  fromSeq: number;
  toSeq: number;
  exchanges: number;
  evidenceSha256: string;
}

export interface Waiver {
  /** A plan item id (`action:…`, `scenario:…`, `pack:…`). */
  item: string;
  reason: string;
  grantedBy: string;
}

export interface Appeal {
  appealId: string;
  reason: string;
  by: string;
  at: string;
  status: "OPEN" | "UPHELD" | "DISMISSED";
  resolution?: { by: string; at: string; note: string };
}

export interface CertificateItem {
  id: string;
  requirement: "required" | "when-seen" | "excluded";
  outcome: "met" | "waived" | "unmet" | "seen" | "not-seen" | "excluded";
  detail: string;
}

/** Signed by the Network Admin key over the JCS of every member but `signature`. */
export interface Certificate {
  certificateId: string;
  subscriberId: string;
  role: CertifiedRole;
  domain: "ONDC:FIS14:FD";
  version: string;
  specSha256: string;
  tableHash: string;
  /** `digest`: SHA-256 hex of the declaration's JCS, so a change without a new version is seen. */
  declaration: { version: string; effectiveFrom: string; effectiveTo?: string; actionGroups: string[]; digest: string };
  runs: CitedRun[];
  coverage: { required: string[]; exercised: string[] };
  items: CertificateItem[];
  findings: string[];
  waivers: Waiver[];
  verdict: "VALID" | "REFUSED";
  reasons: string[];
  issuedAt: string;
  signer: { keyId: string };
  signature: string;
}

/** A certificate as stored: the signed record, and what happened to it after (never signed). */
export interface StoredCertificate {
  certificate: Certificate;
  appeals: Appeal[];
}

export interface RunStore {
  put(run: Run): void;
  get(runId: string): Run | undefined;
  list(participant?: string): Run[];
}

export interface CertificateStore {
  put(c: StoredCertificate): void;
  get(certificateId: string): StoredCertificate | undefined;
  list(subscriberId?: string): StoredCertificate[];
}

const SAFE_ID = /^[A-Za-z0-9-]+$/;

class JsonDir<T> {
  private readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }
  write(id: string, value: T): void {
    if (!SAFE_ID.test(id)) throw new Error(`unsafe record id ${id}`);
    const tmp = join(this.dir, `.${id}.tmp`);
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
    renameSync(tmp, join(this.dir, `${id}.json`)); // atomic: a reader never sees half a record
  }
  read(id: string): T | undefined {
    if (!SAFE_ID.test(id)) return undefined;
    const f = join(this.dir, `${id}.json`);
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as T) : undefined;
  }
  all(): T[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".json") && !f.startsWith("."))
      .map((f) => JSON.parse(readFileSync(join(this.dir, f), "utf8")) as T);
  }
}

export class FileRunStore implements RunStore {
  private readonly d: JsonDir<Run>;
  constructor(dir: string) {
    this.d = new JsonDir(dir);
  }
  put(run: Run): void {
    this.d.write(run.runId, run);
  }
  get(runId: string): Run | undefined {
    return this.d.read(runId);
  }
  list(participant?: string): Run[] {
    return this.d
      .all()
      .filter((r) => participant === undefined || r.participant === participant)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }
}

export class FileCertificateStore implements CertificateStore {
  private readonly d: JsonDir<StoredCertificate>;
  constructor(dir: string) {
    this.d = new JsonDir(dir);
  }
  put(c: StoredCertificate): void {
    this.d.write(c.certificate.certificateId, c);
  }
  get(certificateId: string): StoredCertificate | undefined {
    return this.d.read(certificateId);
  }
  list(subscriberId?: string): StoredCertificate[] {
    return this.d
      .all()
      .filter((c) => subscriberId === undefined || c.certificate.subscriberId === subscriberId)
      .sort((a, b) => a.certificate.issuedAt.localeCompare(b.certificate.issuedAt));
  }
}
