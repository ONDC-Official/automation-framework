/**
 * Validates FD bodies against the spec's own schemas. The spec is OpenAPI 3.1, whose schemas are
 * JSON Schema 2020-12, so the whole document is handed to a stock 2020-12 validator and a body is
 * checked against the schema at a pointer into it.
 */
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { Spec } from "./spec.ts";

// ajv-formats is CommonJS; under NodeNext its default import is the module object.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as (ajv: Ajv2020) => void;

const SPEC_ID = "urn:ondc:fd:spec";

export interface SchemaIssue {
  path: string;
  message: string;
}

export class Schemas {
  private readonly ajv: Ajv2020;
  private readonly spec: Spec;
  private readonly cache = new Map<string, ReturnType<Ajv2020["compile"]>>();

  constructor(spec: Spec) {
    this.spec = spec;
    // OpenAPI adds keywords plain JSON Schema does not know (example, discriminator, x-fd-*).
    this.ajv = new Ajv2020({ strict: false, allErrors: false, validateFormats: true });
    addFormats(this.ajv);
    const doc = structuredClone(spec.doc) as Record<string, unknown>;
    doc["$id"] = SPEC_ID;
    delete doc["openapi"];
    this.ajv.addSchema(doc);
  }

  /** Issues with `body` against the schema at `pointer`; empty when it is valid. */
  check(pointer: string, body: unknown): SchemaIssue[] {
    let v = this.cache.get(pointer);
    if (!v) {
      v = this.ajv.compile({ $ref: `${SPEC_ID}#${pointer}` });
      this.cache.set(pointer, v);
    }
    if (v(body)) return [];
    return (v.errors ?? []).map((e) => ({ path: e.instancePath || "/", message: `${e.message ?? "invalid"}${e.params && "missingProperty" in e.params ? ` (${String(e.params["missingProperty"])})` : ""}` }));
  }

  request(action: string, body: unknown): SchemaIssue[] {
    const p = this.spec.requestSchema(action);
    return p ? this.check(p, body) : [];
  }

  response(action: string, status: string, body: unknown): SchemaIssue[] {
    const p = this.spec.responseSchema(action, status);
    if (!p) return [{ path: "/", message: `the spec defines no ${status} response for ${action}` }];
    return this.check(p, body);
  }
}
