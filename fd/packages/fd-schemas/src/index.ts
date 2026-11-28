import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ajvModule from "ajv/dist/2020.js";
import formatsModule from "ajv-formats";
import type { ErrorObject, ValidateFunction } from "ajv";
import { computeBundleHash, SCHEMA_BUNDLE_FORMAT, SCHEMA_BUNDLE_ID } from "./format.ts";
import type { SchemaBundle } from "./format.ts";

export { computeBundleHash, SCHEMA_BUNDLE_FORMAT, SCHEMA_BUNDLE_ID } from "./format.ts";
export type { SchemaBundle } from "./format.ts";
export type { ErrorObject } from "ajv";

type AjvCtor = typeof import("ajv/dist/2020.js").default;
type FormatsFn = typeof import("ajv-formats").default;
const Ajv2020 = ((ajvModule as unknown as { default?: AjvCtor }).default ?? ajvModule) as AjvCtor;
const addFormats = ((formatsModule as unknown as { default?: FormatsFn }).default ?? formatsModule) as FormatsFn;

export const BUNDLE_PATH = fileURLToPath(new URL("../generated/schemas.json", import.meta.url));

export class SchemaBundleError extends Error {}

export function loadSchemaBundle(path = BUNDLE_PATH, expectedSpecSha256?: string): SchemaBundle {
  const bundle = JSON.parse(readFileSync(path, "utf8")) as SchemaBundle;
  const problems: string[] = [];
  if (bundle.bundleFormat !== SCHEMA_BUNDLE_FORMAT) problems.push(`bundleFormat is ${bundle.bundleFormat}, expected ${SCHEMA_BUNDLE_FORMAT}`);
  if (bundle.$id !== SCHEMA_BUNDLE_ID) problems.push(`$id is ${bundle.$id}, expected ${SCHEMA_BUNDLE_ID}`);
  const actual = computeBundleHash(bundle);
  if (actual !== bundle.bundleHash) problems.push(`bundleHash ${bundle.bundleHash} does not match (computed ${actual})`);
  if (expectedSpecSha256 !== undefined && bundle.spec?.sha256 !== expectedSpecSha256) {
    problems.push(`bundle was generated from spec ${bundle.spec?.sha256}, expected ${expectedSpecSha256}`);
  }
  if (problems.length > 0) throw new SchemaBundleError(`${path}: ${problems.join("; ")}`);
  return bundle;
}

export interface ValidationResult {
  valid: boolean;
  errors: ErrorObject[];
}

/**
 * Validates FD bodies against the bundle. OpenAPI 3.1 schemas are JSON Schema 2020-12; the
 * `x-fd-*` annotations are ignored, and string formats are checked.
 */
export class FdValidator {
  private readonly ajv;
  private readonly cache = new Map<string, ValidateFunction>();
  readonly bundle: SchemaBundle;

  constructor(bundle: SchemaBundle = loadSchemaBundle()) {
    this.bundle = bundle;
    this.ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: true });
    addFormats(this.ajv);
    this.ajv.addSchema(bundle as object);
  }

  /** Validates against a JSON Pointer into the bundle, e.g. `/actions/quote_request/request` or `/$defs/Money`. */
  validateAt(pointer: string, instance: unknown): ValidationResult {
    let fn = this.cache.get(pointer);
    if (!fn) {
      const fragment = pointer.split("/").map(encodeURIComponent).join("/");
      fn = this.ajv.compile({ $ref: `${SCHEMA_BUNDLE_ID}#${fragment}` });
      this.cache.set(pointer, fn);
    }
    const valid = fn(instance) as boolean;
    return { valid, errors: valid ? [] : [...(fn.errors ?? [])] };
  }

  request(action: string, body: unknown): ValidationResult {
    if (this.bundle.actions[action]?.request === undefined) throw new SchemaBundleError(`${action} has no request body schema`);
    return this.validateAt(`/actions/${action}/request`, body);
  }

  response(action: string, body: unknown): ValidationResult {
    if (this.bundle.actions[action]?.response === undefined) throw new SchemaBundleError(`${action} has no SYNC response schema`);
    return this.validateAt(`/actions/${action}/response`, body);
  }

  def(name: string, value: unknown): ValidationResult {
    if (this.bundle.$defs[name] === undefined) throw new SchemaBundleError(`no schema ${name}`);
    return this.validateAt(`/$defs/${name}`, value);
  }
}
