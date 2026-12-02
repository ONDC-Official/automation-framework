import type { Json, JsonObject } from "./load.ts";
import { pointer } from "./pointer.ts";

export const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export type ActionKind = "operation" | "callback" | "webhook";

export interface ActionEntry {
  action: string | undefined;
  kind: ActionKind;
  method: HttpMethod;
  /** Path template for an operation, runtime expression for a callback, name for a webhook. */
  address: string;
  /** For a callback: the action of the operation that declares it. */
  parentAction?: string | undefined;
  /** For a callback: its key in the operation's `callbacks` map. */
  callbackName?: string | undefined;
  operationId: string | undefined;
  mode: string | undefined;
  caller: string | undefined;
  callee: string | undefined;
  actionGroup: string | undefined;
  versionGuard: string | undefined;
  /** Path-level and operation-level parameters, path level first. */
  parameters: Json[];
  /** `servers` override for this path, if any. */
  servers: Json | undefined;
  /** JSON Pointer to the operation object. */
  at: string;
  op: JsonObject;
}

const str = (v: Json | undefined): string | undefined => (typeof v === "string" ? v : undefined);
const obj = (v: Json | undefined): JsonObject | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v : undefined;
const arr = (v: Json | undefined): Json[] => (Array.isArray(v) ? v : []);

function entry(
  op: JsonObject,
  base: Pick<ActionEntry, "kind" | "method" | "address" | "at" | "parameters" | "servers" | "parentAction" | "callbackName">,
): ActionEntry {
  return {
    ...base,
    action: str(op["x-fd-action"]),
    operationId: str(op["operationId"]),
    mode: str(op["x-fd-mode"]),
    caller: str(op["x-fd-caller"]),
    callee: str(op["x-fd-callee"]),
    actionGroup: str(op["x-fd-action-group"]),
    versionGuard: str(op["x-fd-version-guard"]),
    op,
  };
}

/**
 * Every operation, every callback declared on an operation, and every webhook — in document
 * order. Nothing is filtered: an operation with no `x-fd-action` still appears, so a checker
 * can report it.
 */
export function listActions(doc: JsonObject): ActionEntry[] {
  const out: ActionEntry[] = [];
  const paths = obj(doc["paths"]) ?? {};
  for (const [path, rawItem] of Object.entries(paths)) {
    const item = obj(rawItem);
    if (!item) continue;
    const pathParams = arr(item["parameters"]);
    for (const method of HTTP_METHODS) {
      const op = obj(item[method]);
      if (!op) continue;
      const opEntry = entry(op, {
        kind: "operation",
        method,
        address: path,
        at: pointer("paths", path, method),
        parameters: [...pathParams, ...arr(op["parameters"])],
        servers: item["servers"],
      });
      out.push(opEntry);
      for (const [cbName, rawCb] of Object.entries(obj(op["callbacks"]) ?? {})) {
        for (const [expr, rawCbItem] of Object.entries(obj(rawCb) ?? {})) {
          const cbItem = obj(rawCbItem);
          if (!cbItem) continue;
          for (const cbMethod of HTTP_METHODS) {
            const cbOp = obj(cbItem[cbMethod]);
            if (!cbOp) continue;
            out.push(
              entry(cbOp, {
                kind: "callback",
                method: cbMethod,
                address: expr,
                at: pointer("paths", path, method, "callbacks", cbName, expr, cbMethod),
                parameters: arr(cbOp["parameters"]),
                servers: undefined,
                parentAction: opEntry.action,
                callbackName: cbName,
              }),
            );
          }
        }
      }
    }
  }
  for (const [name, rawItem] of Object.entries(obj(doc["webhooks"]) ?? {})) {
    const item = obj(rawItem);
    if (!item) continue;
    for (const method of HTTP_METHODS) {
      const op = obj(item[method]);
      if (!op) continue;
      out.push(
        entry(op, {
          kind: "webhook",
          method,
          address: name,
          at: pointer("webhooks", name, method),
          parameters: arr(op["parameters"]),
          servers: undefined,
        }),
      );
    }
  }
  return out;
}
