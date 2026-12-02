import type { Json, JsonObject } from "@ondc-fd/fd-spec";
import ajvModule from "ajv/dist/2020.js";
import formatsModule from "ajv-formats";
import type { ErrorObject, ValidateFunction } from "ajv";

type AjvCtor = typeof import("ajv/dist/2020.js").default;
type FormatsFn = typeof import("ajv-formats").default;
const Ajv2020 = ((ajvModule as unknown as { default?: AjvCtor }).default ?? ajvModule) as AjvCtor;
const addFormats = ((formatsModule as unknown as { default?: FormatsFn }).default ?? formatsModule) as FormatsFn;

const SPEC_ID = "fd-spec";

/** Encodes a JSON Pointer for use as a URI fragment (RFC 6901 §6). */
function fragment(ptr: string): string {
  return ptr
    .split("/")
    .map((token) => encodeURIComponent(token))
    .join("/");
}

/**
 * Validates instances against schemas that live anywhere in the spec, addressed by JSON Pointer.
 * OpenAPI 3.1 schemas are JSON Schema 2020-12; unknown keywords (`x-fd-*`) are annotations.
 */
export class SpecSchemaValidator {
  private readonly ajv;
  private readonly cache = new Map<string, ValidateFunction>();

  constructor(doc: JsonObject) {
    this.ajv = new Ajv2020({ strict: false, allErrors: true, validateSchema: false, validateFormats: true });
    addFormats(this.ajv);
    this.ajv.addSchema(doc as object, SPEC_ID);
  }

  /** Returns the error list, empty when the instance is valid. Throws if the schema cannot be compiled. */
  validate(schemaPointer: string, instance: Json): ErrorObject[] {
    let fn = this.cache.get(schemaPointer);
    if (!fn) {
      fn = this.ajv.compile({ $ref: `${SPEC_ID}#${fragment(schemaPointer)}` });
      this.cache.set(schemaPointer, fn);
    }
    return fn(instance) ? [] : [...(fn.errors ?? [])];
  }
}

export function describeErrors(errors: ErrorObject[], max = 6): string {
  // Collapse the noise Ajv produces for failed oneOf/anyOf/if branches to the leaf messages.
  const leaf = errors.filter((e) => !["oneOf", "anyOf", "if", "allOf", "not"].includes(e.keyword) || errors.length === 1);
  const list = (leaf.length > 0 ? leaf : errors).map((e) => {
    const extra =
      e.keyword === "additionalProperties"
        ? ` (${String((e.params as { additionalProperty?: string }).additionalProperty)})`
        : e.keyword === "enum" || e.keyword === "const"
          ? ` (${JSON.stringify((e.params as { allowedValues?: unknown; allowedValue?: unknown }).allowedValues ?? (e.params as { allowedValue?: unknown }).allowedValue)})`
          : "";
    return `${e.instancePath || "/"} ${e.message ?? e.keyword}${extra}`;
  });
  const unique = [...new Set(list)];
  return unique.slice(0, max).join("; ") + (unique.length > max ? `; … ${unique.length - max} more` : "");
}
