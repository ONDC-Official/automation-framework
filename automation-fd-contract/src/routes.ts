/**
 * The FD route table, format v1 (FD-ROUTE-TABLE.md): types, the loader that every consumer
 * uses, `tableHash`, and route matching.
 *
 * The table is produced by `@ondc/build-tools parse` and carried in build.yaml as
 * `x-fd-routes`. `loadRouteTable` accepts that build.yaml object, the table object itself,
 * or either as YAML/JSON text, and **fails closed**: a table whose hash does not match its
 * routes, or which is internally inconsistent, is a load error, never a best effort.
 */
import { createHash } from "node:crypto";
import { parse as parseYaml } from "yaml";
import { canonicalJson, isRecord } from "./json.js";
import { actionOf, parseSpec, releaseOf, specOperations, type SpecDocument } from "./spec.js";

export const ROUTE_TABLE_FORMAT_VERSION = 1;
export const FD_DOMAIN = "ONDC:FIS14:FD";

export const ROUTE_KINDS = ["request", "callback", "webhook"] as const;
export const ROUTE_METHODS = ["GET", "POST"] as const;
export const ROUTE_MODES = ["SYNC", "ASYNC_ACK_CALLBACK", "WEBHOOK"] as const;
export const ROUTE_ROLES = ["INVESTOR_APP", "DEPOSIT_ISSUER", "INDEX"] as const;

export type RouteKind = (typeof ROUTE_KINDS)[number];
export type RouteMethod = (typeof ROUTE_METHODS)[number];
export type RouteMode = (typeof ROUTE_MODES)[number];
export type RouteRole = (typeof ROUTE_ROLES)[number];

/** One FD operation. Field order follows FD-ROUTE-TABLE.md. */
export interface FdRoute {
  /** `x-fd-action`; `^[a-z][a-z0-9_]*$`, unique in the table. */
  action: string;
  kind: RouteKind;
  method: RouteMethod;
  /** Requests: the REST path. Callbacks: `/on_<action>`. Webhooks: `/<name>`. */
  path: string;
  /** The `{param}` names of `path`, in path order. */
  pathParams: string[];
  mode: RouteMode;
  /** Role prefixes (`N-01 `, `N-02 `) dropped. */
  caller: RouteRole;
  callee: RouteRole;
  /** Requests in `ASYNC_ACK_CALLBACK` mode: the callback's action. Otherwise null. */
  callback: string | null;
  /** Callbacks: the action of the request they answer. Otherwise null. */
  inReplyTo: string | null;
  /** False for the 13 `GET` reads. */
  hasBody: boolean;
  /** `x-fd-version-guard` (today only `application`), or null. */
  versionGuard: string | null;
  sla: string | null;
  requirements: string[];
  operationId: string | null;
}

export interface FdRouteTable {
  formatVersion: 1;
  domain: string;
  /** Numeric release, as `context.version`: `0.1.4`. */
  version: string;
  /** sha256 (lower-case hex) of `canonicalJson(routes)`. */
  tableHash: string;
  /** Sorted by action. */
  routes: FdRoute[];
}

export class RouteTableError extends Error {
  override name = "RouteTableError";
  constructor(readonly problems: string[]) {
    super(`invalid FD route table:\n  - ${problems.join("\n  - ")}`);
  }
}

/** `sha256(canonical(routes))` as lower-case hex — the `tableHash` of FD-ROUTE-TABLE.md. */
export function computeTableHash(routes: unknown): string {
  return createHash("sha256").update(canonicalJson(routes), "utf8").digest("hex");
}

/** `/deposits/{depositId}` and `/deposits/{id}` are the same template for matching. */
export function normaliseTemplate(path: string): string {
  return path.replace(/\{[^}]+\}/g, "{}");
}

/** `N-01 INVESTOR_APP` → `INVESTOR_APP`. */
export function stripRolePrefix(value: string): string {
  return value.replace(/^N-\d+\s+/, "").trim();
}

function paramsOf(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1] ?? "");
}

/** Code-unit order, so the order (and the hash over it) never depends on a locale. */
function compareRoutes(a: FdRoute, b: FdRoute): number {
  if (a.action !== b.action) return a.action < b.action ? -1 : 1;
  return a.method < b.method ? -1 : a.method > b.method ? 1 : 0;
}

const ACTION = /^[a-z][a-z0-9_]*$/;
const RELEASE = /^\d+(\.\d+)+$/;
const HASH = /^[0-9a-f]{64}$/;

function oneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

function nullableString(value: unknown): boolean {
  return value === null || typeof value === "string";
}

/** Shape problems of one route object, before any cross-route rule. */
function routeShapeProblems(route: unknown, where: string): string[] {
  if (!isRecord(route)) return [`${where}: not an object`];
  const p: string[] = [];
  if (typeof route.action !== "string" || !ACTION.test(route.action)) p.push(`${where}: action ${JSON.stringify(route.action)} is not ^[a-z][a-z0-9_]*$`);
  if (!oneOf(ROUTE_KINDS, route.kind)) p.push(`${where}: kind ${JSON.stringify(route.kind)} is not one of ${ROUTE_KINDS.join("|")}`);
  if (!oneOf(ROUTE_METHODS, route.method)) p.push(`${where}: method ${JSON.stringify(route.method)} is not GET|POST`);
  if (typeof route.path !== "string" || !route.path.startsWith("/")) p.push(`${where}: path must start with "/"`);
  if (!Array.isArray(route.pathParams) || !route.pathParams.every((x) => typeof x === "string")) p.push(`${where}: pathParams must be a string array`);
  if (!oneOf(ROUTE_MODES, route.mode)) p.push(`${where}: mode ${JSON.stringify(route.mode)} is not one of ${ROUTE_MODES.join("|")}`);
  if (!oneOf(ROUTE_ROLES, route.caller)) p.push(`${where}: caller ${JSON.stringify(route.caller)} is not one of ${ROUTE_ROLES.join("|")}`);
  if (!oneOf(ROUTE_ROLES, route.callee)) p.push(`${where}: callee ${JSON.stringify(route.callee)} is not one of ${ROUTE_ROLES.join("|")}`);
  for (const key of ["callback", "inReplyTo", "versionGuard", "sla", "operationId"] as const) {
    if (!nullableString(route[key])) p.push(`${where}: ${key} must be a string or null`);
  }
  if (typeof route.hasBody !== "boolean") p.push(`${where}: hasBody must be a boolean`);
  if (!Array.isArray(route.requirements) || !route.requirements.every((x) => typeof x === "string")) p.push(`${where}: requirements must be a string array`);
  return p;
}

/**
 * Every problem with a table, or `[]`. Checks the shape, the hash, the order, and the rules
 * every consumer relies on: unique actions, unambiguous templates, path params matching the
 * path, bodiless GETs, async requests naming their callback and callbacks naming their
 * request (both ways), webhooks in WEBHOOK mode, and one direction per action — an `on_*`
 * action is sent by the issuer, any other by the investor app.
 */
export function routeTableProblems(table: unknown): string[] {
  if (!isRecord(table)) return ["the route table is not an object"];
  const p: string[] = [];
  if (table.formatVersion !== ROUTE_TABLE_FORMAT_VERSION) p.push(`formatVersion ${JSON.stringify(table.formatVersion)} is not ${ROUTE_TABLE_FORMAT_VERSION}`);
  if (typeof table.domain !== "string" || table.domain.length === 0) p.push("domain is missing");
  if (typeof table.version !== "string" || !RELEASE.test(table.version)) p.push(`version ${JSON.stringify(table.version)} is not digits and dots`);
  if (typeof table.tableHash !== "string" || !HASH.test(table.tableHash)) p.push("tableHash is not 64 lower-case hex digits");
  if (!Array.isArray(table.routes)) return [...p, "routes is not an array"];

  const shapeProblems = table.routes.flatMap((r, i) => routeShapeProblems(r, `routes[${i}]`));
  if (shapeProblems.length > 0) return [...p, ...shapeProblems];
  const routes = table.routes as FdRoute[];

  if (typeof table.tableHash === "string" && HASH.test(table.tableHash)) {
    const actual = computeTableHash(routes);
    if (actual !== table.tableHash) p.push(`tableHash ${table.tableHash} does not match the routes (computed ${actual})`);
  }

  const byAction = new Map<string, FdRoute>();
  const templates = new Map<string, string>();
  routes.forEach((route, i) => {
    const where = `${route.action} (${route.method} ${route.path})`;
    if (i > 0 && compareRoutes(routes[i - 1] as FdRoute, route) >= 0) p.push(`${where}: routes are not sorted by action`);
    if (byAction.has(route.action)) p.push(`${where}: action declared twice`);
    byAction.set(route.action, route);

    const key = `${route.method} ${normaliseTemplate(route.path)}`;
    const clash = templates.get(key);
    if (clash !== undefined) p.push(`${where}: ambiguous with ${clash} (same method and template)`);
    templates.set(key, `${route.method} ${route.path}`);

    if (paramsOf(route.path).join(",") !== route.pathParams.join(",")) p.push(`${where}: pathParams ${JSON.stringify(route.pathParams)} do not match the path`);
    if (route.method === "GET" && route.hasBody) p.push(`${where}: a GET read must not have a body`);
    if (route.kind === "request" && route.mode === "ASYNC_ACK_CALLBACK" && route.callback === null) p.push(`${where}: asynchronous request declares no callback`);
    if (route.kind === "request" && route.mode !== "ASYNC_ACK_CALLBACK" && route.callback !== null) p.push(`${where}: only an asynchronous request has a callback`);
    if (route.kind !== "request" && route.callback !== null) p.push(`${where}: only a request has a callback`);
    if (route.kind === "callback" && route.inReplyTo === null) p.push(`${where}: callback does not name its request`);
    if (route.kind !== "callback" && route.inReplyTo !== null) p.push(`${where}: only a callback has inReplyTo`);
    if (route.kind === "callback" && route.mode !== "ASYNC_ACK_CALLBACK") p.push(`${where}: callback has mode ${route.mode}`);
    if (route.kind === "webhook" && route.mode !== "WEBHOOK") p.push(`${where}: webhook has mode ${route.mode}`);
    if (route.kind === "request" && route.mode === "WEBHOOK") p.push(`${where}: a request cannot be in WEBHOOK mode`);
    if (route.kind !== "request" && route.path !== `/${route.action}`) p.push(`${where}: a ${route.kind} is addressed at /${route.action}`);
    const sender = route.action.startsWith("on_") ? "DEPOSIT_ISSUER" : "INVESTOR_APP";
    if (route.caller !== sender) p.push(`${where}: caller ${route.caller}, but every ${route.action.startsWith("on_") ? "on_*" : "non-on_"} action is sent by ${sender}`);
  });

  for (const route of routes) {
    if (route.kind === "callback" && route.inReplyTo !== null) {
      const request = byAction.get(route.inReplyTo);
      if (!request) p.push(`${route.action}: answers ${route.inReplyTo}, which is not in the table`);
      else if (request.callback !== route.action) p.push(`${route.action}: ${route.inReplyTo} names callback ${String(request.callback)}`);
    }
    if (route.kind === "request" && route.callback !== null) {
      const callback = byAction.get(route.callback);
      if (!callback || callback.kind !== "callback" || callback.inReplyTo !== route.action) p.push(`${route.action}: callback ${route.callback} is not a callback answering it`);
    }
  }
  return p;
}

/** A matched route: the route and its decoded path parameters. */
export interface RouteMatch {
  route: FdRoute;
  params: Record<string, string>;
}

/** A loaded, validated route table with lookups. */
export interface RouteIndex {
  readonly table: FdRouteTable;
  readonly routes: readonly FdRoute[];
  /** The route for an action, or undefined. */
  find(action: string): FdRoute | undefined;
  /** The route for an action; throws when the action is not in the table. */
  get(action: string): FdRoute;
  /**
   * Matches a request line to a route by FD-ROUTE-TABLE.md's rules: method first, then path; a
   * literal segment beats a `{param}`; a `{param}` matches one non-empty segment and its value
   * is percent-decoded. `path` is relative to the participant's base URL (`subscriber_url`
   * for requests, `bap_uri` for callbacks); any query string is ignored.
   */
  match(method: string, path: string): RouteMatch | undefined;
}

function buildIndex(table: FdRouteTable): RouteIndex {
  const byAction = new Map(table.routes.map((r) => [r.action, r] as const));
  const compiled = table.routes.map((route) => ({ route, segments: route.path.split("/").slice(1) }));
  return {
    table,
    routes: table.routes,
    find: (action) => byAction.get(action),
    get(action) {
      const route = byAction.get(action);
      if (!route) throw new RouteTableError([`action ${action} is not in the route table`]);
      return route;
    },
    match(method, rawPath) {
      const upper = method.toUpperCase();
      const path = rawPath.split(/[?#]/, 1)[0] ?? "";
      if (!path.startsWith("/")) return undefined;
      const segments = path.split("/").slice(1);
      let best: { match: RouteMatch; score: string } | undefined;
      for (const { route, segments: template } of compiled) {
        if (route.method !== upper || template.length !== segments.length) continue;
        const params: Record<string, string> = {};
        let score = "";
        let ok = true;
        for (let i = 0; i < template.length && ok; i++) {
          const t = template[i] as string;
          const s = segments[i] as string;
          const param = /^\{([^}]+)\}$/.exec(t);
          if (param?.[1]) {
            if (s.length === 0) ok = false;
            else {
              try {
                params[param[1]] = decodeURIComponent(s);
              } catch {
                ok = false;
              }
              score += "0";
            }
          } else if (t === s) {
            score += "1";
          } else {
            ok = false;
          }
        }
        // A literal at the first differing position wins: compare the literal/param patterns.
        if (ok && (!best || score > best.score)) best = { match: { route, params }, score };
      }
      return best?.match;
    },
  };
}

/**
 * Loads and validates a route table. `input` may be a build.yaml object (its `x-fd-routes`
 * is used), the table object itself, or either as YAML/JSON text. Throws `RouteTableError`
 * listing every problem when the table is not exactly right.
 */
export function loadRouteTable(input: unknown): RouteIndex {
  let value: unknown = typeof input === "string" ? parseYaml(input, { maxAliasCount: -1 }) : input;
  if (isRecord(value) && "x-fd-routes" in value) value = value["x-fd-routes"];
  const problems = routeTableProblems(value);
  if (problems.length > 0) throw new RouteTableError(problems);
  return buildIndex(structuredClone(value) as FdRouteTable);
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Derives the route table straight from the canonical FD spec (paths, `callbacks` and
 * top-level `webhooks`) by FD-ROUTE-TABLE.md's rules, as the fd-protocol converter and
 * `@ondc/build-tools parse` together do. The workbench's table of record is the one in
 * build.yaml; this exists so tests, and anything holding only the spec, get the same table.
 */
export function deriveRouteTable(spec: string | SpecDocument): FdRouteTable {
  const doc = parseSpec(spec);
  const routes: FdRoute[] = [];
  for (const operation of specOperations(doc)) {
    const action = actionOf(operation);
    if (action === undefined) continue;
    const op = operation.op;
    const mode = String(op["x-fd-mode"] ?? "") as RouteMode;
    const path = operation.kind === "request" ? operation.path : `/${action}`;
    const callbackOp = operation.callbacks[0];
    const requirements = op["x-fd-requirements"];
    routes.push({
      action,
      kind: operation.kind,
      method: operation.method.toUpperCase() as RouteMethod,
      path,
      pathParams: paramsOf(path),
      mode,
      caller: stripRolePrefix(String(op["x-fd-caller"] ?? "")) as RouteRole,
      callee: stripRolePrefix(String(op["x-fd-callee"] ?? "")) as RouteRole,
      callback: callbackOp ? (actionOf(callbackOp) ?? null) : null,
      inReplyTo: operation.parent ? (actionOf(operation.parent) ?? null) : null,
      hasBody: operation.method !== "get" && op.requestBody !== undefined,
      versionGuard: textOrNull(op["x-fd-version-guard"]),
      sla: textOrNull(op["x-fd-sla"]),
      requirements: Array.isArray(requirements) ? requirements.map(String) : [],
      operationId: textOrNull(op.operationId),
    });
  }
  routes.sort(compareRoutes);
  return {
    formatVersion: ROUTE_TABLE_FORMAT_VERSION,
    domain: FD_DOMAIN,
    version: releaseOf(doc),
    tableHash: computeTableHash(routes),
    routes,
  };
}
