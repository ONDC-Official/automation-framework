import type { Json } from "./load.ts";

/** Escapes one JSON Pointer reference token (RFC 6901). */
export function escapeToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

export function unescapeToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

export function pointer(...tokens: (string | number)[]): string {
  return tokens.map((t) => "/" + escapeToken(String(t))).join("");
}

/**
 * Resolves a JSON Pointer against `root`. Returns `undefined` when any step is missing, so a
 * caller can tell "absent" from a present `null`.
 */
export function getAt(root: Json, ptr: string): Json | undefined {
  if (ptr === "") return root;
  if (!ptr.startsWith("/")) return undefined;
  let node: Json | undefined = root;
  for (const raw of ptr.slice(1).split("/")) {
    const token = unescapeToken(raw);
    if (node === null || node === undefined || typeof node !== "object") return undefined;
    if (Array.isArray(node)) {
      if (!/^(0|[1-9][0-9]*)$/.test(token)) return undefined;
      node = node[Number(token)];
    } else {
      if (!Object.prototype.hasOwnProperty.call(node, token)) return undefined;
      node = node[token];
    }
  }
  return node;
}

/** Converts a local `$ref` (`#/a/b`) to a JSON Pointer, or `undefined` for a non-local ref. */
export function refToPointer(ref: string): string | undefined {
  if (!ref.startsWith("#")) return undefined;
  return decodeURIComponent(ref.slice(1));
}
