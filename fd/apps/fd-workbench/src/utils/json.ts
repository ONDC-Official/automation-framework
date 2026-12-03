/** Small JSON helpers the workbench's parts share. */
import type { JsonObject } from "@ondc-fd/fd-transport";

export const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);

/** `v` if it is an object, else an empty one (so a missing member reads as absent). */
export const obj = (v: unknown): JsonObject => (isObj(v) ? v : {});

/** A message body, or an empty object when it is not JSON. */
export const parse = (text: string): JsonObject => {
  try {
    return obj(JSON.parse(text));
  } catch {
    return {};
  }
};

/** Key order does not matter when two values are compared. */
export const canonical = (v: unknown): unknown => (Array.isArray(v) ? v.map(canonical) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);
