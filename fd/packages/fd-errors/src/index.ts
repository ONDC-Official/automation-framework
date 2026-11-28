import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const ERROR_CATALOGUE_FORMAT = "fd-error-catalogue/1";
export const CATALOGUE_PATH = fileURLToPath(new URL("../generated/errors.json", import.meta.url));

export interface ErrorCode {
  code: string;
  class: string;
  /** The RejectionReason the code is for; null for a transport code, which has none. */
  reason: string | null;
  /** The reason, or a transport code's own name (e.g. SIGNATURE_INVALID). Unique. */
  name: string;
  retryable: boolean;
  meaning: string;
  /** `spec`: the spec's own catalogue. `workbench`: provisional, from spec/supplements/error-codes.yaml (reason codes and transport codes). */
  source: "spec" | "workbench";
}

export interface ErrorCatalogue {
  format: typeof ERROR_CATALOGUE_FORMAT;
  spec: { version: string; sha256: string };
  codes: ErrorCode[];
}

export class ErrorCatalogueError extends Error {}

export function loadErrorCatalogue(path = CATALOGUE_PATH, expectedSpecSha256?: string): ErrorCatalogue {
  const cat = JSON.parse(readFileSync(path, "utf8")) as ErrorCatalogue;
  if (cat.format !== ERROR_CATALOGUE_FORMAT) throw new ErrorCatalogueError(`${path}: format is ${cat.format}`);
  if (expectedSpecSha256 !== undefined && cat.spec.sha256 !== expectedSpecSha256) {
    throw new ErrorCatalogueError(`${path}: generated from spec ${cat.spec.sha256}, expected ${expectedSpecSha256}`);
  }
  return cat;
}

/** Lookup by code, and by reason — with the class, where a reason has codes in more than one. */
export class ErrorCodes {
  private readonly byCode = new Map<string, ErrorCode>();
  private readonly byReason = new Map<string, ErrorCode[]>();
  private readonly byName = new Map<string, ErrorCode[]>();

  constructor(catalogue: ErrorCatalogue = loadErrorCatalogue()) {
    for (const c of catalogue.codes) {
      if (this.byCode.has(c.code)) throw new ErrorCatalogueError(`duplicate code ${c.code}`);
      this.byCode.set(c.code, c);
      if (c.reason !== null) this.byReason.set(c.reason, [...(this.byReason.get(c.reason) ?? []), c]);
      this.byName.set(c.name, [...(this.byName.get(c.name) ?? []), c]);
    }
  }

  get(code: string): ErrorCode | undefined {
    return this.byCode.get(code);
  }

  /**
   * The code to send for a reason. Where the reason has codes in several classes (for example
   * DATA_MISMATCH_WITHIN_APPLICATION: IDENTITY against the issuer's record, PROTOCOL within the
   * application), `errorClass` is required and picks between them.
   */
  forReason(reason: string, errorClass?: string): ErrorCode {
    const list = this.byReason.get(reason) ?? [];
    const pick = errorClass === undefined ? list : list.filter((c) => c.class === errorClass);
    if (pick.length === 1) return pick[0]!;
    if (pick.length === 0) throw new ErrorCatalogueError(`no code for ${reason}${errorClass ? ` in class ${errorClass}` : ""}`);
    throw new ErrorCatalogueError(`${reason} has codes in several classes (${pick.map((c) => c.code).join(", ")}); name the class`);
  }

  /** A transport code by its name, e.g. `SIGNATURE_INVALID`. */
  transport(name: string): ErrorCode {
    const c = (this.byName.get(name) ?? []).filter((x) => x.reason === null);
    if (c.length !== 1) throw new ErrorCatalogueError(`no transport code named ${name}`);
    return c[0]!;
  }

  all(): ErrorCode[] {
    return [...this.byCode.values()];
  }
}
