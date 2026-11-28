import type { ActionEntry, Json, JsonObject, LoadedSpec } from "@ondc-fd/fd-spec";
import { getAt, listActions } from "@ondc-fd/fd-spec";
import type { Mode, Role, Route, RouteTable } from "@ondc-fd/fd-routes";
import { computeTableHash, ROUTE_TABLE_FORMAT, templatesOverlap } from "@ondc-fd/fd-routes";
import { GenerateError } from "./errors-util.ts";

function roleOf(party: string | undefined, at: string): Role {
  if (party === "N-01 INVESTOR_APP") return "INVESTOR_APP";
  if (party === "N-02 DEPOSIT_ISSUER") return "DEPOSIT_ISSUER";
  if (party === "INDEX") return "INDEX";
  throw new GenerateError(`${at}: party "${party}" is not N-01 INVESTOR_APP, N-02 DEPOSIT_ISSUER or INDEX`);
}

const strs = (v: Json | undefined): string[] => (Array.isArray(v) ? v.map(String) : []);
const strOrNull = (v: Json | undefined): string | null => (typeof v === "string" ? v : null);

function need<T>(v: T | undefined, what: string, at: string): T {
  if (v === undefined) throw new GenerateError(`${at}: ${what} is missing`);
  return v;
}

/** Builds the route table. Throws, rather than guessing, on anything the format cannot express. */
export function buildRouteTable(spec: LoadedSpec): RouteTable {
  const doc: JsonObject = spec.doc;
  const entries = listActions(doc);
  const ops = new Map<string, ActionEntry>(entries.filter((e) => e.kind === "operation").map((e) => [need(e.action, "x-fd-action", e.at), e]));

  const routes: Route[] = entries.map((e) => {
    const action = need(e.action, "x-fd-action", e.at);
    const mode = need(e.mode, "x-fd-mode", e.at) as Mode;
    const sender = roleOf(e.caller, e.at);
    const receiver = roleOf(e.callee, e.at);
    if (sender === "INDEX") throw new GenerateError(`${e.at}: the INDEX never sends a request`);
    const parent = e.kind === "callback" ? ops.get(need(e.parentAction, "parent action", e.at)) : undefined;
    if (e.kind === "callback" && !parent) throw new GenerateError(`${e.at}: callback's operation not found`);

    let path: string;
    let pathSource: Route["pathSource"];
    if (e.kind === "operation") {
      path = e.address;
      pathSource = "spec";
    } else if (e.kind === "callback") {
      const expected = `{$request.body#/context/bap_uri}/${action}`;
      if (e.address !== expected) throw new GenerateError(`${e.at}: callback address ${e.address} is not ${expected}`);
      path = `/${action}`;
      pathSource = "callback";
    } else {
      path = `/${action}`;
      pathSource = "changelog";
    }
    const method = e.method.toUpperCase();
    if (method !== "GET" && method !== "POST") throw new GenerateError(`${e.at}: method ${method} is not GET or POST`);

    const callbacks = e.op["callbacks"];
    const callbackNames = callbacks && typeof callbacks === "object" && !Array.isArray(callbacks) ? Object.keys(callbacks) : [];
    if (callbackNames.length > 1) throw new GenerateError(`${e.at}: more than one callback (${callbackNames.join(", ")})`);

    const group = e.kind === "callback" ? parent!.actionGroup : e.actionGroup;
    const phaseNode = e.kind === "callback" ? parent!.op["x-fd-phase"] : e.op["x-fd-phase"];
    const hasBody = e.op["requestBody"] !== undefined;
    if (method === "GET" && hasBody) throw new GenerateError(`${e.at}: GET with a body`);
    if (method === "POST" && !hasBody) throw new GenerateError(`${e.at}: POST without a body`);
    const syncBody = mode === "SYNC" && getAt(e.op, "/responses/200") !== undefined;

    return {
      action,
      kind: e.kind,
      method,
      path,
      pathSource,
      pathParams: [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!),
      sender,
      receiver,
      base: sender === "INVESTOR_APP" ? "bpp_uri" : "bap_uri",
      mode,
      actionGroup: need(group, "x-fd-action-group", e.at),
      phase: need(strOrNull(phaseNode) ?? undefined, "x-fd-phase", e.at),
      versionGuard: e.versionGuard === "application",
      callback: callbackNames[0] ?? null,
      answers: e.kind === "callback" ? parent!.action! : null,
      requestSchema: hasBody ? `/actions/${action}/request` : null,
      responseSchema: syncBody ? `/actions/${action}/response` : null,
      requirements: strs(e.op["x-fd-requirements"]),
      useCases: strs(e.op["x-fd-use-cases"]),
      sla: strOrNull(e.op["x-fd-sla"]),
      obligedParty: strOrNull(e.op["x-fd-obliged-party"]),
      precondition: strOrNull(e.op["x-fd-precondition"]),
    };
  });

  // The matcher relies on these: one route per action, and no two routes a receiver could confuse.
  const seen = new Set<string>();
  for (const r of routes) {
    if (seen.has(r.action)) throw new GenerateError(`action ${r.action} appears twice`);
    seen.add(r.action);
  }
  for (let i = 0; i < routes.length; i++) {
    for (let j = i + 1; j < routes.length; j++) {
      const a = routes[i]!;
      const b = routes[j]!;
      if (a.method === b.method && a.receiver === b.receiver && templatesOverlap(a.path, b.path)) {
        throw new GenerateError(`${a.method} ${a.path} (${a.action}) and ${b.path} (${b.action}) overlap for receiver ${a.receiver}`);
      }
    }
  }
  for (const r of routes) {
    if (r.kind === "operation" && r.mode === "ASYNC_ACK_CALLBACK" && r.callback === null) throw new GenerateError(`${r.action}: ASYNC without callback`);
    if (r.callback !== null && !routes.some((x) => x.action === r.callback && x.answers === r.action)) {
      throw new GenerateError(`${r.action}: callback ${r.callback} has no route`);
    }
  }

  return {
    format: ROUTE_TABLE_FORMAT,
    spec: { version: String(getAt(doc, "/info/version")), sha256: spec.sha256 },
    tableHash: computeTableHash(routes),
    routes,
  };
}
