import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { computeTableHash, ROUTE_TABLE_FORMAT } from "./format.ts";
import type { RouteTable } from "./format.ts";

export { canonicalJson, computeTableHash, ROUTE_TABLE_FORMAT, stableStringify } from "./format.ts";
export type { Kind, Mode, Role, Route, RouteTable } from "./format.ts";
export { buildPath, RouteMatcher, templatesOverlap } from "./match.ts";
export type { RouteMatch } from "./match.ts";

export const ROUTES_PATH = fileURLToPath(new URL("../generated/routes.json", import.meta.url));

export class RouteTableError extends Error {}

/** Problems with a table's own integrity; empty when it is sound. */
export function verifyRouteTable(table: RouteTable): string[] {
  const p: string[] = [];
  if (table.format !== ROUTE_TABLE_FORMAT) p.push(`format is ${String(table.format)}, expected ${ROUTE_TABLE_FORMAT}`);
  if (!/^[0-9a-f]{64}$/.test(table.spec?.sha256 ?? "")) p.push("spec.sha256 is not 64 lower-case hex digits");
  if (!Array.isArray(table.routes)) return [...p, "routes is not an array"];
  const actual = computeTableHash(table.routes);
  if (actual !== table.tableHash) p.push(`tableHash ${table.tableHash} does not match the routes (computed ${actual})`);
  return p;
}

/**
 * Loads the generated table and refuses it unless its hash holds and, when given, it was
 * generated from the spec with `expectedSpecSha256`.
 */
export function loadRouteTable(path = ROUTES_PATH, expectedSpecSha256?: string): RouteTable {
  const table = JSON.parse(readFileSync(path, "utf8")) as RouteTable;
  const problems = verifyRouteTable(table);
  if (expectedSpecSha256 !== undefined && table.spec?.sha256 !== expectedSpecSha256) {
    problems.push(`table was generated from spec ${table.spec?.sha256}, expected ${expectedSpecSha256}`);
  }
  if (problems.length > 0) throw new RouteTableError(`${path}: ${problems.join("; ")}`);
  return table;
}
