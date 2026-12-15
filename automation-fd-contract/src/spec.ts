/**
 * Reading the FD OpenAPI document: parsing, local `$ref`s, and the walk over every operation
 * — requests under `paths`, their paired `callbacks`, and top-level `webhooks`.
 */
import { parse as parseYaml } from "yaml";
import { getAtPointer, isRecord, pointer } from "./json.js";

export type SpecDocument = Record<string, unknown>;

export class SpecError extends Error {
  override name = "SpecError";
}

/**
 * Accepts the spec as YAML or JSON text, or as an already-parsed object, and returns the
 * document object. Throws `SpecError` when it is not an OpenAPI document.
 */
export function parseSpec(input: string | SpecDocument): SpecDocument {
  const doc: unknown = typeof input === "string" ? parseYaml(input, { maxAliasCount: -1 }) : input;
  if (!isRecord(doc)) throw new SpecError("the spec is not a YAML/JSON object");
  if (typeof doc.openapi !== "string") throw new SpecError("the spec has no `openapi` version; is this an OpenAPI document?");
  return doc;
}

/** Resolves a document-local `$ref` ("#/components/…"). Throws on an external or broken one. */
export function resolveRef(doc: SpecDocument, ref: string): unknown {
  if (!ref.startsWith("#")) throw new SpecError(`external $ref not supported: ${ref}`);
  const target = getAtPointer(doc, ref.slice(1));
  if (target === undefined) throw new SpecError(`$ref does not resolve: ${ref}`);
  return target;
}

/** Follows `$ref`s until the node is not a reference. */
export function deref(doc: SpecDocument, node: unknown): unknown {
  let current = node;
  for (let hops = 0; isRecord(current) && typeof current.$ref === "string"; hops++) {
    if (hops > 32) throw new SpecError("$ref chain too long (cycle?)");
    current = resolveRef(doc, current.$ref);
  }
  return current;
}

export const HTTP_METHODS = ["get", "put", "post", "delete", "patch"] as const;

export type OperationKind = "request" | "callback" | "webhook";

export interface SpecOperation {
  kind: OperationKind;
  /** Lower-case HTTP method as written in the spec. */
  method: string;
  /**
   * For a request, its REST path. For a callback, the callback URL expression as written
   * (`{$request.body#/context/bap_uri}/on_x`). For a webhook, its name.
   */
  path: string;
  /** JSON Pointer to the operation object in the document. */
  pointer: string;
  op: Record<string, unknown>;
  /** For a callback: the request operation it answers. */
  parent?: SpecOperation;
  /** For a request: its callbacks. */
  callbacks: SpecOperation[];
}

/**
 * Every operation in the document, in document order: each request followed by its
 * callbacks, then the webhooks.
 */
export function specOperations(doc: SpecDocument): SpecOperation[] {
  const out: SpecOperation[] = [];
  const paths = isRecord(doc.paths) ? doc.paths : {};
  for (const [path, item] of Object.entries(paths)) {
    if (!isRecord(item)) continue;
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isRecord(op)) continue;
      const request: SpecOperation = {
        kind: "request",
        method,
        path,
        pointer: pointer("paths", path, method),
        op,
        callbacks: [],
      };
      out.push(request);
      const callbacks = isRecord(op.callbacks) ? op.callbacks : {};
      for (const [name, callback] of Object.entries(callbacks)) {
        if (!isRecord(callback)) continue;
        for (const [expression, cbItem] of Object.entries(callback)) {
          if (!isRecord(cbItem)) continue;
          for (const cbMethod of HTTP_METHODS) {
            const cbOp = cbItem[cbMethod];
            if (!isRecord(cbOp)) continue;
            const cb: SpecOperation = {
              kind: "callback",
              method: cbMethod,
              path: expression,
              pointer: pointer("paths", path, method, "callbacks", name, expression, cbMethod),
              op: cbOp,
              parent: request,
              callbacks: [],
            };
            request.callbacks.push(cb);
            out.push(cb);
          }
        }
      }
    }
  }
  const webhooks = isRecord(doc.webhooks) ? doc.webhooks : {};
  for (const [name, item] of Object.entries(webhooks)) {
    if (!isRecord(item)) continue;
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isRecord(op)) continue;
      out.push({ kind: "webhook", method, path: name, pointer: pointer("webhooks", name, method), op, callbacks: [] });
    }
  }
  return out;
}

/** The operation's `x-fd-action`, or undefined. */
export function actionOf(operation: SpecOperation): string | undefined {
  const action = operation.op["x-fd-action"];
  return typeof action === "string" ? action : undefined;
}

/** `info.version` without its pre-release label: `0.1.4` for `0.1.4-draft`. */
export function releaseOf(doc: SpecDocument): string {
  const version = isRecord(doc.info) ? doc.info.version : undefined;
  const match = typeof version === "string" ? /^(\d+(?:\.\d+)+)/.exec(version) : null;
  if (!match?.[1]) throw new SpecError(`info.version ${String(version)} has no numeric release`);
  return match[1];
}

/** Every `[pointer, node]` pair in a JSON tree, depth first. */
export function* walkJson(node: unknown, ptr = ""): Generator<[string, unknown]> {
  yield [ptr, node];
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) yield* walkJson(node[i], `${ptr}/${i}`);
  } else if (isRecord(node)) {
    for (const [key, value] of Object.entries(node)) {
      yield* walkJson(value, `${ptr}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`);
    }
  }
}
