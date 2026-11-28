import type { JsonObject, LoadedSpec } from "@ondc-fd/fd-spec";
import { getAt } from "@ondc-fd/fd-spec";
import type { ErrorCatalogue, ErrorCode } from "@ondc-fd/fd-errors";
import { ERROR_CATALOGUE_FORMAT } from "@ondc-fd/fd-errors";
import { GenerateError } from "./errors-util.ts";

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);

function entry(code: string, raw: unknown, source: ErrorCode["source"]): ErrorCode {
  if (!isObj(raw)) throw new GenerateError(`${code}: not an object`);
  const { class: cls, reason, retryable, meaning } = raw;
  if (typeof cls !== "string" || typeof reason !== "string" || typeof retryable !== "boolean" || typeof meaning !== "string") {
    throw new GenerateError(`${code}: class, reason, retryable and meaning must all be present`);
  }
  return { code, class: cls, reason, name: reason, retryable, meaning, source };
}

function transportEntry(code: string, raw: unknown): ErrorCode {
  if (!isObj(raw)) throw new GenerateError(`${code}: not an object`);
  const { class: cls, name, retryable, meaning } = raw;
  if (typeof cls !== "string" || typeof name !== "string" || typeof retryable !== "boolean" || typeof meaning !== "string") {
    throw new GenerateError(`${code}: class, name, retryable and meaning must all be present`);
  }
  return { code, class: cls, reason: null, name, retryable, meaning, source: "workbench" };
}

/**
 * The spec's catalogue and the workbench supplement, in one list sorted by code. The spec
 * checker has already validated both (CAT-*, SUP-*); this refuses to merge if they overlap.
 */
export function buildErrorCatalogue(spec: LoadedSpec, supplement: JsonObject): ErrorCatalogue {
  const specCodes = getAt(spec.doc, "/components/schemas/Error/x-fd-error-codes");
  if (!isObj(specCodes)) throw new GenerateError("spec has no error catalogue");
  if (supplement["appliesToSpecSha256"] !== spec.sha256) {
    throw new GenerateError(`supplement applies to spec ${String(supplement["appliesToSpecSha256"])}, not ${spec.sha256}`);
  }
  const extra = supplement["codes"];
  if (!isObj(extra)) throw new GenerateError("supplement has no codes");

  const codes: ErrorCode[] = Object.entries(specCodes).map(([c, raw]) => entry(c, raw, "spec"));
  const specReasons = new Set(codes.map((c) => c.reason));
  for (const [c, raw] of Object.entries(extra)) {
    const e = entry(c, raw, "workbench");
    if (codes.some((x) => x.code === c)) throw new GenerateError(`${c} is in both the spec and the supplement`);
    if (specReasons.has(e.reason)) throw new GenerateError(`${c}: the spec already codes ${e.reason}`);
    codes.push(e);
  }
  const transport = supplement["transportCodes"];
  for (const [c, raw] of Object.entries(isObj(transport) ? transport : {})) {
    const e = transportEntry(c, raw);
    if (codes.some((x) => x.code === c)) throw new GenerateError(`${c} is defined twice`);
    if (codes.some((x) => x.name === e.name)) throw new GenerateError(`name ${e.name} is used twice`);
    codes.push(e);
  }
  codes.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  return {
    format: ERROR_CATALOGUE_FORMAT,
    spec: { version: String(getAt(spec.doc, "/info/version")), sha256: spec.sha256 },
    codes,
  };
}
