/**
 * The FD error catalogue and the `Error` object.
 *
 * The catalogue is read from the spec — `x-fd-error-codes`, wherever it sits (today on
 * `components.schemas.Error`) — and the rules an `Error` must satisfy are read from the
 * `Error` schema itself: its required members, the `ErrorClass` and `RejectionReason`
 * enums, the code pattern, and the `allOf` if/then rules that tie a reason to a class, to
 * `retryable: false` and to a required `fieldPath`. Nothing here is a hand-copied list.
 */
import { isRecord } from "./json.js";
import { deref, parseSpec, SpecError, walkJson, type SpecDocument } from "./spec.js";

export interface CatalogueEntry {
  code: string;
  class: string;
  reason: string;
  retryable: boolean;
  meaning: string;
}

/** The FD `Error` object (components.schemas.Error). */
export interface FdError {
  code: string;
  class: string;
  reason?: string;
  message: string;
  obligedParty: string;
  retryable: boolean;
  retryAfter?: string;
  remedy?: string;
  reference?: string;
  fieldPath?: string;
}

export interface MakeErrorOptions {
  /**
   * Who must act. The spec gives no enum, only examples — `N-01 INVESTOR_APP`,
   * `N-02 DEPOSIT_ISSUER`, `A-01 investor` (see `OBLIGED_PARTY_EXAMPLES`).
   */
  obligedParty: string;
  /** Human-readable, for logs and support. Defaults to the catalogue's `meaning`. */
  message?: string;
  /** ISO 8601 duration. Required when the code is retryable; refused when it is not. */
  retryAfter?: string;
  remedy?: string;
  reference?: string;
  /** JSON Pointer into the request payload. Required wherever the reason names a field. */
  fieldPath?: string;
}

/** The `obligedParty` values the spec's `Error` schema gives as examples. Not an enum. */
export const OBLIGED_PARTY_EXAMPLES = ["N-01 INVESTOR_APP", "N-02 DEPOSIT_ISSUER", "A-01 investor"] as const;

export class CatalogueError extends Error {
  override name = "CatalogueError";
  constructor(readonly problems: string[]) {
    super(`FD error catalogue problem:\n  - ${problems.join("\n  - ")}`);
  }
}

/** A reason-conditioned rule from `Error.allOf`: if `reason` ∈ reasons then … */
interface ReasonRule {
  reasons: string[];
  required: string[];
  classConst?: string;
  retryableConst?: boolean;
}

interface ErrorSchemaRules {
  required: string[];
  codePattern: RegExp;
  classes: string[];
  reasons: string[];
  reasonRules: ReasonRule[];
}

export interface ErrorCatalogue {
  /** Registered codes, in spec order. */
  readonly entries: ReadonlyMap<string, CatalogueEntry>;
  /** `ErrorClass` enum. */
  readonly errorClasses: readonly string[];
  /** `RejectionReason` enum. */
  readonly reasons: readonly string[];
  /** Reasons for which the `Error` schema requires `fieldPath`. */
  readonly fieldPathReasons: readonly string[];
  has(code: string): boolean;
  /** The entry for a code; throws `CatalogueError` for an unregistered code. */
  get(code: string): CatalogueEntry;
  /** Registered codes carrying a reason (two codes share `DATA_MISMATCH_WITHIN_APPLICATION`). */
  codesForReason(reason: string): string[];
  /** Builds a spec-valid `Error` for a registered code. Throws for an unknown code or bad options. */
  makeError(code: string, opts: MakeErrorOptions): FdError;
  /**
   * Every way `error` departs from the `Error` schema or the catalogue, or `[]`. An
   * unregistered code is a problem: every rejection carries its registered code.
   */
  errorProblems(error: unknown): string[];
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function readErrorSchema(doc: SpecDocument): ErrorSchemaRules {
  const schemas = isRecord(doc.components) && isRecord(doc.components.schemas) ? doc.components.schemas : undefined;
  const error = schemas && isRecord(schemas.Error) ? schemas.Error : undefined;
  if (!error) throw new SpecError("components.schemas.Error is missing");
  const props = isRecord(error.properties) ? error.properties : {};
  const code = deref(doc, props.code);
  const cls = deref(doc, props.class);
  const reason = deref(doc, props.reason);
  const pattern = isRecord(code) && typeof code.pattern === "string" ? code.pattern : undefined;
  if (!pattern) throw new SpecError("Error.code has no pattern");
  const classes = isRecord(cls) ? stringArray(cls.enum) : [];
  const reasons = isRecord(reason) ? stringArray(reason.enum) : [];
  if (classes.length === 0) throw new SpecError("Error.class (ErrorClass) has no enum");
  if (reasons.length === 0) throw new SpecError("Error.reason (RejectionReason) has no enum");

  const reasonRules: ReasonRule[] = [];
  for (const clause of Array.isArray(error.allOf) ? error.allOf : []) {
    if (!isRecord(clause) || !isRecord(clause.if) || !isRecord(clause.then)) continue;
    const ifProps = isRecord(clause.if.properties) ? clause.if.properties : {};
    const onReason = isRecord(ifProps.reason) ? ifProps.reason : undefined;
    if (!onReason) continue;
    const when = typeof onReason.const === "string" ? [onReason.const] : stringArray(onReason.enum);
    const thenProps = isRecord(clause.then.properties) ? clause.then.properties : {};
    const rule: ReasonRule = { reasons: when, required: stringArray(clause.then.required) };
    if (isRecord(thenProps.class) && typeof thenProps.class.const === "string") rule.classConst = thenProps.class.const;
    if (isRecord(thenProps.retryable) && typeof thenProps.retryable.const === "boolean") rule.retryableConst = thenProps.retryable.const;
    reasonRules.push(rule);
  }
  return { required: stringArray(error.required), codePattern: new RegExp(pattern), classes, reasons, reasonRules };
}

/** Finds every `x-fd-error-codes` map in the document, wherever it sits, and merges them. */
function readCodes(doc: SpecDocument, rules: ErrorSchemaRules): Map<string, CatalogueEntry> {
  const problems: string[] = [];
  const entries = new Map<string, CatalogueEntry>();
  let found = 0;
  for (const [ptr, node] of walkJson(doc)) {
    if (!isRecord(node) || !("x-fd-error-codes" in node)) continue;
    found++;
    const codes = node["x-fd-error-codes"];
    if (!isRecord(codes)) {
      problems.push(`${ptr}/x-fd-error-codes is not a map`);
      continue;
    }
    for (const [code, raw] of Object.entries(codes)) {
      const where = `${code} (${ptr})`;
      if (!isRecord(raw)) {
        problems.push(`${where}: not an object`);
        continue;
      }
      const entry = { code, class: raw.class, reason: raw.reason, retryable: raw.retryable, meaning: raw.meaning };
      if (!rules.codePattern.test(code)) problems.push(`${where}: code does not match ${rules.codePattern.source}`);
      if (typeof entry.class !== "string" || !rules.classes.includes(entry.class)) problems.push(`${where}: class ${String(entry.class)} is not an ErrorClass`);
      else if (code.split("-")[1] !== entry.class) problems.push(`${where}: an FD code reads FD-<CLASS>-nnnn, but its class is ${entry.class}`);
      if (typeof entry.reason !== "string" || !rules.reasons.includes(entry.reason)) problems.push(`${where}: reason ${String(entry.reason)} is not a RejectionReason`);
      if (typeof entry.retryable !== "boolean") problems.push(`${where}: retryable is not a boolean`);
      if (typeof entry.meaning !== "string" || entry.meaning.length === 0) problems.push(`${where}: meaning is missing`);
      for (const rule of rules.reasonRules) {
        if (typeof entry.reason !== "string" || !rule.reasons.includes(entry.reason)) continue;
        if (rule.classConst !== undefined && entry.class !== rule.classConst) problems.push(`${where}: reason ${entry.reason} must be class ${rule.classConst}`);
        if (rule.retryableConst !== undefined && entry.retryable !== rule.retryableConst) problems.push(`${where}: reason ${entry.reason} must be retryable: ${rule.retryableConst}`);
      }
      const existing = entries.get(code);
      if (existing && JSON.stringify(existing) !== JSON.stringify(entry)) problems.push(`${where}: registered twice with different definitions`);
      entries.set(code, entry as CatalogueEntry);
    }
  }
  if (found === 0) problems.push("the spec has no x-fd-error-codes");
  if (problems.length > 0) throw new CatalogueError(problems);
  return entries;
}

const OPTIONAL_STRINGS = ["reason", "retryAfter", "remedy", "reference", "fieldPath"] as const;
const ISO_DURATION = /^P(?!$)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/;

/**
 * Reasons the spec requires a refusal to carry but registers no code for: the eligibility block
 * reasons (a REJECTED after BLOCKED), CONSENT_ABSENT_OR_EXPIRED (x-fd-precondition) and
 * WITHIN_LOCK_IN (a withdrawal inside minimumHoldingPeriod).
 */
const BLOCK_REASONS = ["RELATIONSHIP_FROZEN", "RELATIONSHIP_DORMANT", "CHANNEL_NOT_PERMITTED", "CONSENT_ABSENT_OR_EXPIRED", "WITHIN_LOCK_IN"];

function errorProblemsFor(rules: ErrorSchemaRules, entries: Map<string, CatalogueEntry>, error: unknown): string[] {
  if (!isRecord(error)) return ["the error is not an object"];
  const p: string[] = [];
  for (const key of rules.required) if (!(key in error)) p.push(`${key} is required`);
  if ("code" in error && (typeof error.code !== "string" || !rules.codePattern.test(error.code))) p.push(`code ${JSON.stringify(error.code)} does not match ${rules.codePattern.source}`);
  if ("class" in error && (typeof error.class !== "string" || !rules.classes.includes(error.class))) p.push(`class ${JSON.stringify(error.class)} is not an ErrorClass`);
  if ("message" in error && typeof error.message !== "string") p.push("message must be a string");
  if ("obligedParty" in error && (typeof error.obligedParty !== "string" || error.obligedParty.length === 0)) p.push("obligedParty must be a non-empty string");
  if ("retryable" in error && typeof error.retryable !== "boolean") p.push("retryable must be a boolean");
  for (const key of OPTIONAL_STRINGS) if (key in error && typeof error[key] !== "string") p.push(`${key} must be a string`);
  if (typeof error.reason === "string" && !rules.reasons.includes(error.reason)) p.push(`reason ${error.reason} is not a RejectionReason`);
  if (typeof error.fieldPath === "string" && error.fieldPath !== "" && !error.fieldPath.startsWith("/")) p.push(`fieldPath ${error.fieldPath} is not a JSON Pointer`);
  // Error.retryAfter: "Required when `retryable` is true."
  if (error.retryable === true && typeof error.retryAfter !== "string") p.push("retryAfter is required when retryable is true");
  if (typeof error.retryAfter === "string" && !ISO_DURATION.test(error.retryAfter)) p.push(`retryAfter ${error.retryAfter} is not an ISO 8601 duration`);
  if (typeof error.reason === "string") {
    for (const rule of rules.reasonRules) {
      if (!rule.reasons.includes(error.reason)) continue;
      for (const key of rule.required) if (!(key in error)) p.push(`${key} is required when reason is ${error.reason}`);
      if (rule.classConst !== undefined && error.class !== rule.classConst) p.push(`class must be ${rule.classConst} when reason is ${error.reason}`);
      if (rule.retryableConst !== undefined && error.retryable !== rule.retryableConst) p.push(`retryable must be ${rule.retryableConst} when reason is ${error.reason}`);
    }
  }
  if (typeof error.code === "string" && rules.codePattern.test(error.code)) {
    const entry = entries.get(error.code);
    // Spec gap: a reason the spec requires but registers no code for cannot carry a registered code.
    const uncoded = typeof error.reason === "string" && BLOCK_REASONS.includes(error.reason) && ![...entries.values()].some((e) => e.reason === error.reason);
    if (!entry) {
      if (!uncoded) p.push(`code ${error.code} is not a registered code`);
    } else {
      if (error.class !== entry.class) p.push(`code ${entry.code} is class ${entry.class}, not ${String(error.class)}`);
      if (error.reason !== entry.reason) p.push(`code ${entry.code} has reason ${entry.reason}, not ${String(error.reason)}`);
      if (error.retryable !== entry.retryable) p.push(`code ${entry.code} is retryable: ${entry.retryable}`);
    }
  }
  return p;
}

/** Loads the error catalogue and the `Error` rules from the FD spec (YAML/JSON text or object). */
export function loadCatalogue(spec: string | SpecDocument): ErrorCatalogue {
  const doc = parseSpec(spec);
  const rules = readErrorSchema(doc);
  const entries = readCodes(doc, rules);
  const fieldPathReasons = [...new Set(rules.reasonRules.filter((r) => r.required.includes("fieldPath")).flatMap((r) => r.reasons))];

  const get = (code: string): CatalogueEntry => {
    const entry = entries.get(code);
    if (!entry) throw new CatalogueError([`unknown error code ${code}`]);
    return entry;
  };

  return {
    entries,
    errorClasses: rules.classes,
    reasons: rules.reasons,
    fieldPathReasons,
    has: (code) => entries.has(code),
    get,
    codesForReason: (reason) => [...entries.values()].filter((e) => e.reason === reason).map((e) => e.code),
    makeError(code, opts) {
      const entry = get(code);
      const problems: string[] = [];
      if (typeof opts?.obligedParty !== "string" || opts.obligedParty.trim().length === 0) problems.push(`${code}: obligedParty is required`);
      if (!entry.retryable && opts?.retryAfter !== undefined) problems.push(`${code} is not retryable, so it carries no retryAfter`);
      if (problems.length > 0) throw new CatalogueError(problems);
      const error: FdError = {
        code: entry.code,
        class: entry.class,
        reason: entry.reason,
        message: opts.message ?? entry.meaning,
        obligedParty: opts.obligedParty,
        retryable: entry.retryable,
      };
      if (opts.retryAfter !== undefined) error.retryAfter = opts.retryAfter;
      if (opts.remedy !== undefined) error.remedy = opts.remedy;
      if (opts.reference !== undefined) error.reference = opts.reference;
      if (opts.fieldPath !== undefined) error.fieldPath = opts.fieldPath;
      const invalid = errorProblemsFor(rules, entries, error);
      if (invalid.length > 0) throw new CatalogueError(invalid.map((x) => `${code}: ${x}`));
      return error;
    },
    errorProblems: (error) => errorProblemsFor(rules, entries, error),
  };
}
