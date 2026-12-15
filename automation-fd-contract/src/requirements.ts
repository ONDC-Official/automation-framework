/**
 * The requirement map: which PRD requirement IDs (`x-fd-requirements`) each FD action
 * traces to, and the reverse. Built from the spec — requests under `paths`, their
 * `callbacks`, and top-level `webhooks` — or from a route table, which carries the same
 * `requirements` per route.
 */
import type { FdRoute, FdRouteTable, RouteIndex } from "./routes.js";
import { actionOf, parseSpec, specOperations, type SpecDocument } from "./spec.js";

export interface RequirementLookupOptions {
  /**
   * A callback whose operation declares no requirements of its own (true of every callback
   * in v0.1.4) answers for its request's: with this set, the request's IDs are returned.
   */
  inheritFromRequest?: boolean;
}

export interface RequirementMap {
  /** Every action, in source order. */
  readonly actions: readonly string[];
  /** Every requirement ID, sorted. */
  readonly requirementIds: readonly string[];
  hasAction(action: string): boolean;
  /** The action's own requirement IDs (`[]` when it declares none). Throws for an unknown action. */
  requirementsFor(action: string, opts?: RequirementLookupOptions): string[];
  /** The actions that cite a requirement ID (`[]` when none does). */
  actionsFor(requirementId: string): string[];
  /** For a callback, the request it answers; otherwise undefined. */
  requestOf(action: string): string | undefined;
}

export class RequirementMapError extends Error {
  override name = "RequirementMapError";
}

interface Row {
  action: string;
  requirements: string[];
  inReplyTo: string | undefined;
}

function build(rows: Row[]): RequirementMap {
  const byAction = new Map<string, Row>();
  for (const row of rows) {
    if (byAction.has(row.action)) throw new RequirementMapError(`action ${row.action} is declared twice`);
    byAction.set(row.action, row);
  }
  const byRequirement = new Map<string, string[]>();
  for (const row of rows) {
    for (const id of row.requirements) {
      const actions = byRequirement.get(id) ?? [];
      if (!actions.includes(row.action)) actions.push(row.action);
      byRequirement.set(id, actions);
    }
  }
  const row = (action: string): Row => {
    const found = byAction.get(action);
    if (!found) throw new RequirementMapError(`unknown action ${action}`);
    return found;
  };
  return {
    actions: rows.map((r) => r.action),
    requirementIds: [...byRequirement.keys()].sort(),
    hasAction: (action) => byAction.has(action),
    requirementsFor(action, opts) {
      const own = row(action);
      if (own.requirements.length === 0 && opts?.inheritFromRequest && own.inReplyTo !== undefined) {
        return [...row(own.inReplyTo).requirements];
      }
      return [...own.requirements];
    },
    actionsFor: (id) => [...(byRequirement.get(id) ?? [])],
    requestOf: (action) => row(action).inReplyTo,
  };
}

function ids(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(String))];
}

/** Builds the requirement map from the FD spec (YAML/JSON text or object). */
export function requirementMapFromSpec(spec: string | SpecDocument): RequirementMap {
  const doc = parseSpec(spec);
  const rows: Row[] = [];
  for (const operation of specOperations(doc)) {
    const action = actionOf(operation);
    if (action === undefined) continue;
    rows.push({
      action,
      requirements: ids(operation.op["x-fd-requirements"]),
      inReplyTo: operation.parent ? actionOf(operation.parent) : undefined,
    });
  }
  return build(rows);
}

/** Builds the requirement map from a loaded route table, or a table / route list. */
export function requirementMapFromRoutes(source: RouteIndex | FdRouteTable | readonly FdRoute[]): RequirementMap {
  const routes: readonly FdRoute[] = Array.isArray(source) ? source : (source as { routes: readonly FdRoute[] }).routes;
  return build(routes.map((r) => ({ action: r.action, requirements: ids(r.requirements), inReplyTo: r.inReplyTo ?? undefined })));
}
