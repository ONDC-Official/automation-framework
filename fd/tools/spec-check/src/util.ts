import type { Json, JsonObject } from "@ondc-fd/fd-spec";
import { deref } from "@ondc-fd/fd-spec";

export const isObj = (v: Json | undefined): v is JsonObject =>
  v !== null && v !== undefined && typeof v === "object" && !Array.isArray(v);

export const asStr = (v: Json | undefined): string | undefined => (typeof v === "string" ? v : undefined);

export function safeDeref(doc: JsonObject, node: Json | undefined): Json | undefined {
  try {
    return deref(doc, node);
  } catch {
    return undefined;
  }
}

/** The `$ref` string of a node, if it is a reference object. */
export function refOf(node: Json | undefined): string | undefined {
  return isObj(node) ? asStr(node["$ref"]) : undefined;
}

export const schemaName = (ref: string | undefined): string | undefined =>
  ref?.startsWith("#/components/schemas/") ? ref.slice("#/components/schemas/".length) : undefined;

/**
 * The names of the component schemas a schema is composed from at its top level: itself if
 * it is a reference, and every reference in its top-level `allOf`, followed through references.
 * Property schemas are not entered.
 */
export function topLevelComposition(doc: JsonObject, schema: Json | undefined, depth = 0): Set<string> {
  const out = new Set<string>();
  if (depth > 8 || !isObj(schema)) return out;
  const direct = schemaName(refOf(schema));
  if (direct) {
    out.add(direct);
    for (const n of topLevelComposition(doc, safeDeref(doc, schema), depth + 1)) out.add(n);
    return out;
  }
  const allOf = schema["allOf"];
  if (Array.isArray(allOf)) {
    for (const part of allOf) for (const n of topLevelComposition(doc, part, depth + 1)) out.add(n);
  }
  return out;
}

/** Visits every node with its token path. */
export function walk(node: Json | undefined, visit: (node: Json, tokens: (string | number)[]) => void, tokens: (string | number)[] = []): void {
  if (node === undefined) return;
  visit(node, tokens);
  if (node === null || typeof node !== "object") return;
  if (Array.isArray(node)) node.forEach((c, i) => walk(c, visit, [...tokens, i]));
  else for (const [k, c] of Object.entries(node)) walk(c, visit, [...tokens, k]);
}

/** Maps a spec role string (`N-02 DEPOSIT_ISSUER`, `INDEX`) to the `ParticipantRole` that originates as it. */
export function roleOf(party: string | undefined): string | undefined {
  if (party === undefined) return undefined;
  if (party.includes("INVESTOR_APP")) return "INVESTOR_APP";
  if (party.includes("DEPOSIT_ISSUER")) return "DEPOSIT_ISSUER";
  if (party.trim() === "INDEX") return "NETWORK_ADMIN";
  return undefined;
}
