import type { Json, JsonObject } from "./load.ts";
import { getAt, pointer, refToPointer } from "./pointer.ts";

export interface RefSite {
  /** Where the `$ref` appears. */
  at: string;
  ref: string;
}

/** Walks the whole document and lists every `$ref`, with its location. */
export function listRefs(doc: Json): RefSite[] {
  const out: RefSite[] = [];
  const walk = (node: Json, tokens: (string | number)[]) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((child, i) => walk(child, [...tokens, i]));
      return;
    }
    const ref = node["$ref"];
    if (typeof ref === "string") out.push({ at: pointer(...tokens), ref });
    for (const [key, child] of Object.entries(node)) walk(child, [...tokens, key]);
  };
  walk(doc, []);
  return out;
}

export interface UnresolvedRef extends RefSite {
  reason: string;
}

/** Every `$ref` that is not local or does not resolve. */
export function unresolvedRefs(doc: JsonObject): UnresolvedRef[] {
  return listRefs(doc).flatMap((site) => {
    const ptr = refToPointer(site.ref);
    if (ptr === undefined) return [{ ...site, reason: "not a local reference" }];
    return getAt(doc, ptr) === undefined ? [{ ...site, reason: "target does not exist" }] : [];
  });
}

/**
 * Follows `$ref` chains on a node (not deeply) until a non-ref node is reached. Throws on a
 * missing target or a cycle.
 */
export function deref(doc: JsonObject, node: Json | undefined): Json | undefined {
  const seen = new Set<string>();
  let current = node;
  while (current !== null && typeof current === "object" && !Array.isArray(current) && typeof current["$ref"] === "string") {
    const ref = current["$ref"];
    if (seen.has(ref)) throw new Error(`reference cycle at ${ref}`);
    seen.add(ref);
    const ptr = refToPointer(ref);
    if (ptr === undefined) throw new Error(`non-local reference ${ref}`);
    const next = getAt(doc, ptr);
    if (next === undefined) throw new Error(`unresolved reference ${ref}`);
    current = next;
  }
  return current;
}
