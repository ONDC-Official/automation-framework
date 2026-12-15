/**
 * JSON values, JSON Pointers and a key-sorted canonical form. Shared by every module.
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * True for an object literal (or a null-prototype object) from **any** realm. Comparing the
 * prototype with this realm's `Object.prototype` is not enough: under Jest each test file runs in
 * its own `vm` context, and `structuredClone` there returns objects whose prototype is the outer
 * realm's `Object.prototype`.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (Object.prototype.toString.call(value) !== "[object Object]") return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** True when `value` is plain JSON: no undefined, functions, symbols, NaN or Infinity. */
export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true;
  switch (typeof value) {
    case "string":
    case "boolean":
      return true;
    case "number":
      return Number.isFinite(value);
    case "object": {
      if (Array.isArray(value)) return value.every(isJsonValue);
      if (!isPlainObject(value)) return false; // a Date, Map, class instance…
      return Object.values(value as Record<string, unknown>).every(isJsonValue);
    }
    default:
      return false;
  }
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
    return out;
  }
  return value;
}

/**
 * JSON with every object's keys sorted (recursively, by UTF-16 code unit), no whitespace,
 * non-ASCII left as-is: `JSON.stringify` of a key-sorted value. This is the canonical form
 * FD-ROUTE-TABLE.md specifies for `tableHash`. It is **not** RFC 8785 (see `digest.ts`).
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

/** Structural equality of two JSON values, ignoring object key order. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/** Escapes one JSON Pointer reference token (RFC 6901). */
export function escapePointerToken(token: string | number): string {
  return String(token).replace(/~/g, "~0").replace(/\//g, "~1");
}

export function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** Builds a JSON Pointer from reference tokens: `pointer("message", "parties", 0)` → `/message/parties/0`. */
export function pointer(...tokens: (string | number)[]): string {
  return tokens.map((t) => "/" + escapePointerToken(t)).join("");
}

/** Resolves a JSON Pointer against `doc`; `undefined` when any step is missing. */
export function getAtPointer(doc: unknown, ptr: string): unknown {
  if (ptr === "") return doc;
  if (!ptr.startsWith("/")) return undefined;
  let node: unknown = doc;
  for (const raw of ptr.slice(1).split("/")) {
    const token = unescapePointerToken(raw);
    if (Array.isArray(node)) {
      if (!/^(0|[1-9][0-9]*)$/.test(token)) return undefined;
      node = node[Number(token)];
    } else if (isRecord(node)) {
      if (!Object.prototype.hasOwnProperty.call(node, token)) return undefined;
      node = node[token];
    } else {
      return undefined;
    }
  }
  return node;
}

/** Deep copy of a JSON value. */
export function cloneJson<T>(value: T): T {
  return structuredClone(value);
}
