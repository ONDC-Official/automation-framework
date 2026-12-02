import { fileURLToPath } from "node:url";
import type { Json, JsonObject } from "@ondc-fd/fd-spec";
import { loadSpec, unescapeToken } from "@ondc-fd/fd-spec";
import type { Finding } from "../src/types.ts";

export const SPEC_PATH = fileURLToPath(new URL("../../../spec/ondc-fd-protocol.yaml", import.meta.url));
export const PIN_PATH = `${SPEC_PATH}.sha256`;

const pristine = loadSpec(SPEC_PATH, PIN_PATH).doc;

/** A fresh, mutable copy of the pinned spec. */
export const freshDoc = (): JsonObject => structuredClone(pristine);

function parentOf(doc: JsonObject, ptr: string): { parent: { [k: string]: Json } | Json[]; key: string } {
  const tokens = ptr.slice(1).split("/").map(unescapeToken);
  const key = tokens.pop()!;
  let node: Json = doc;
  for (const t of tokens) {
    const next: Json | undefined = Array.isArray(node) ? node[Number(t)] : (node as JsonObject)[t];
    if (next === undefined || next === null || typeof next !== "object") throw new Error(`no node at ${ptr} (stopped at ${t})`);
    node = next;
  }
  return { parent: node as { [k: string]: Json } | Json[], key };
}

export function setAt(doc: JsonObject, ptr: string, value: Json): void {
  const { parent, key } = parentOf(doc, ptr);
  if (Array.isArray(parent)) parent[Number(key)] = value;
  else parent[key] = value;
}

export function deleteAt(doc: JsonObject, ptr: string): void {
  const { parent, key } = parentOf(doc, ptr);
  if (Array.isArray(parent)) parent.splice(Number(key), 1);
  else {
    if (!(key in parent)) throw new Error(`nothing to delete at ${ptr}`);
    delete parent[key];
  }
}

export const errorsOf = (findings: Finding[]) => findings.filter((f) => f.severity === "error");
export const rulesOf = (findings: Finding[]) => [...new Set(errorsOf(findings).map((f) => f.rule))].sort();

/** JSON Pointer helpers for the paths used in tests. */
export const P = {
  op: (path: string, method: string) => `/paths/${path.replace(/~/g, "~0").replace(/\//g, "~1")}/${method}`,
  example: (name: string) => `/components/examples/${name}/value`,
};
