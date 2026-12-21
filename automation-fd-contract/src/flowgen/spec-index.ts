/**
 * What flowgen reads from the spec about each action: its route (mode, caller, callback), its
 * action group, and the schemas its request body carries.
 */
import { isRecord } from "../json.js";
import { deriveRouteTable, loadRouteTable, type FdRoute, type RouteIndex } from "../routes.js";
import { actionOf, resolveRef, specOperations, type SpecDocument } from "../spec.js";
import { GROUP_WEBHOOKS } from "./vocab.js";
import type { Side } from "./types.js";

/** One spec action as flowgen reads it. */
export interface ActionInfo {
  route: FdRoute;
  /** `x-fd-action-group`; for a callback, its request's group; for a webhook, the group that makes it mandatory. */
  group: string;
  /** The request body as written in the spec, or undefined. */
  requestBody: unknown;
}

/** Lookups over one spec, built once per generation. */
export interface SpecIndex {
  routes: RouteIndex;
  /** The spec version (e.g. `0.1.4`), from the route table. */
  release: string;
  /** Undefined when the spec has no such action; build.ts reports it as missing. */
  find(action: string): ActionInfo | undefined;
  /** The side that sends an action: the investor app or the issuer (INDEX counts as the issuer side). */
  sideOf(action: string): Side;
  /** The action group of an action; empty when the spec gives none. */
  groupOf(action: string): string;
  /** Requests an investor app sends whose body carries `schema`, fewest `$ref` hops first. */
  carriers(schema: string): string[];
}

/** The `$ref`s a node holds, without following them; examples are skipped as sample data. */
const directRefs = (node: unknown, out: string[] = []): string[] => {
  if (Array.isArray(node)) {
    for (const n of node) directRefs(n, out);
    return out;
  }
  if (!isRecord(node)) return out;
  if (typeof node.$ref === "string") {
    out.push(node.$ref);
    return out;
  }
  for (const [k, v] of Object.entries(node)) if (k !== "examples" && k !== "example") directRefs(v, out);
  return out;
};

/** Indexes a spec; `routes` saves deriving the route table again when the caller has it. */
export function indexSpec(spec: SpecDocument, routes?: RouteIndex): SpecIndex {
  const index = routes ?? loadRouteTable(deriveRouteTable(spec));
  const groups = new Map<string, string>();
  const bodies = new Map<string, unknown>();
  for (const op of specOperations(spec)) {
    const action = actionOf(op);
    if (!action) continue;
    const g = op.op["x-fd-action-group"];
    if (typeof g === "string") groups.set(action, g);
    if (op.op.requestBody !== undefined) bodies.set(action, op.op.requestBody);
  }
  // Callbacks and webhooks carry no group of their own: take it from the request answered, or the
  // group that makes the webhook mandatory.
  for (const r of index.routes) {
    if (r.kind === "callback" && r.inReplyTo && !groups.has(r.action)) {
      const g = groups.get(r.inReplyTo);
      if (g) groups.set(r.action, g);
    }
  }
  for (const [g, hooks] of Object.entries(GROUP_WEBHOOKS)) for (const h of hooks) if (!groups.has(h)) groups.set(h, g);

  // Breadth-first over `$ref`s: how many hops from a request body to `schema`, Infinity if it
  // isn't reachable (or is more than 11 hops away).
  const hops = (body: unknown, schema: string): number => {
    let frontier = directRefs(body);
    const seen = new Set<string>();
    for (let d = 1; frontier.length && d < 12; d++) {
      const next: string[] = [];
      for (const ref of frontier) {
        if (seen.has(ref)) continue;
        seen.add(ref);
        const m = /^#\/components\/schemas\/(.+)$/.exec(ref);
        if (m && m[1] === schema) return d;
        // An unresolvable ref is a dead end, not an error.
        let target: unknown;
        try {
          target = resolveRef(spec, ref);
        } catch {
          target = undefined;
        }
        directRefs(target, next);
      }
      frontier = next;
    }
    return Infinity;
  };

  const find = (action: string): ActionInfo | undefined => {
    const route = index.find(action);
    return route ? { route, group: groups.get(action) ?? "", requestBody: bodies.get(action) } : undefined;
  };

  return {
    routes: index,
    release: index.table.version,
    find,
    sideOf: (action) => (index.find(action)?.caller === "INVESTOR_APP" ? "INV" : "ISS"),
    groupOf: (action) => groups.get(action) ?? "",
    carriers: (schema) =>
      index.routes
        .filter((r) => r.kind === "request" && r.caller === "INVESTOR_APP" && bodies.has(r.action))
        .map((r) => ({ a: r.action, h: hops(bodies.get(r.action), schema) }))
        .filter((x) => x.h < Infinity)
        .sort((a, b) => a.h - b.h || a.a.localeCompare(b.a))
        .map((x) => x.a),
  };
}
