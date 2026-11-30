import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FdEdge, Evidence, FD_BASE_PATH, HttpRegistry, MemoryRegistry, readBody, SEGMENT_OF } from "@ondc-fd/fd-edge";
import type { Exchange, Identity, JsonObject, Registry, RegistryRecord } from "@ondc-fd/fd-edge";
import { ErrorCodes, loadErrorCatalogue } from "@ondc-fd/fd-errors";
import type { Role, RouteTable } from "@ondc-fd/fd-routes";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { FdValidator, loadSchemaBundle } from "@ondc-fd/fd-schemas";
import { IssuerModel, Simulator, TestClock } from "@ondc-fd/fd-simulator";
import { loadTemplates } from "@ondc-fd/fd-templates";
import { istTimestamp, publicKeyObject } from "@ondc-fd/fd-wire";
import { coverageCounts, loadCatalogue, playable, runInvestorAppChecks, runScenarios, runSweep, SCENARIO_NEEDS } from "@ondc-fd/fd-scenarios";
import { Certification } from "@ondc-fd/fd-certification";
import type { Declaration } from "@ondc-fd/fd-certification";
import { certificationRoute } from "./certification.ts";
import { SessionStore, sessionRoute } from "./sessions.ts";
import { RedisClient } from "./workbench/redis.ts";
import { WorkbenchEngine } from "./workbench/engine.ts";
import type { Directives } from "./workbench/directives.ts";
import { workbenchRoute, API_BASE, API_SEGMENT, FD_DOMAIN, FD_VERSION } from "./workbench/routes.ts";
import { ruleSource, validatePayload } from "./workbench/validate.ts";
import { StateKeeper } from "./workbench/keeper.ts";
import { generateReport } from "./workbench/report/index.ts";
import { sessionPolicy } from "./workbench/settings.ts";
import type { InboundPolicy } from "@ondc-fd/fd-edge";
import type { JvalTest } from "./workbench/jval.ts";
import { scenarioTarget } from "./scenarios.ts";
import type { PlaygroundParts } from "./scenarios.ts";
import { judge, maskExchange, reportHtml, reportJson } from "@ondc-fd/fd-judge";
import type { PackCheck, ScenarioOutcome } from "@ondc-fd/fd-judge";
import type { Participant, StateDir } from "./state.ts";
import { ensureDir, ensureTls, loadControlToken, loadKeys, loadParticipants, saveParticipants } from "./state.ts";

export const WORKBENCH_IDS: Record<Role, { subscriberId: string; uniqueKeyId: string; type: string }> = {
  DEPOSIT_ISSUER: { subscriberId: "issuer.fd-workbench.local", uniqueKeyId: "wb-issuer-1", type: "BPP" },
  INDEX: { subscriberId: "index.fd-workbench.local", uniqueKeyId: "wb-index-1", type: "BPP" },
  INVESTOR_APP: { subscriberId: "investor-app.fd-workbench.local", uniqueKeyId: "wb-investor-app-1", type: "BAP" },
};

const UI = fileURLToPath(new URL("./console.html", import.meta.url));

export interface PlaygroundOptions {
  /** State directory: keys, TLS, participants, evidence log. */
  stateDir: string;
  port?: number;
  host?: string;
  /** The origin counterparties use to reach the playground. Defaults to https://localhost:<port>. */
  publicOrigin?: string;
  /** Serve plain HTTP instead of HTTPS (the spec requires https URIs, so counterparties' bodies will fail the schema). */
  insecureHttp?: boolean;
  /** Delay before a callback is sent, ms. */
  callbackDelayMs?: number;
  /** The issuer's VKYC window for scripted transactions (FD on the Beckn workbench); default 30 s. */
  vkycWindowMs?: number;
  /** Delay before an accepted payment is realised and the deposit booked, ms. */
  realisationDelayMs?: number;
  /** Accept self-signed certificates when calling counterparties. Default true: the playground is local. */
  insecureOutboundTls?: boolean;
  /**
   * Other subscriber ids for the workbench's roles. Only for running a second playground as a
   * participant against the first (tests); a workbench keeps WORKBENCH_IDS.
   */
  subscriberIds?: Partial<Record<Role, string>>;
  /**
   * Another Registry's lookup URL, consulted when a subscriber is not in this playground's own.
   * Lets a second playground act as a participant that trusts the first one's Registry.
   */
  upstreamRegistry?: string;
  /**
   * FD on the Beckn workbench: the shared Redis the website's sessions live in, and automation-db
   * for payloads. With it the workbench serves its issuer and investor app at the api-service
   * paths the website shows (`<origin>/api-service/ONDC:FIS14:FD/<version>/seller` and `/buyer`)
   * and answers the website's flow calls (workbench/engine.ts).
   */
  /** `directives`: the flows' directives, fixed (tests); otherwise read from FD's build in automation-db (`dbUrl`). */
  workbench?: { redisUrl: string; dbUrl?: string; dbApiKey?: string; directives?: Directives };
}

export interface Playground {
  origin: string;
  server: Server;
  edge: FdEdge;
  registry: MemoryRegistry;
  evidence: Evidence;
  simulator: Simulator;
  issuer: IssuerModel;
  /** The issuer's business clock, which scenarios move forward. */
  clock: TestClock;
  identities: Record<Role, Identity>;
  routes: RouteTable;
  certPath?: string;
  /** Required on every /control/* call but GET /control/info. Kept in <state>/control-token. */
  controlToken: string;
  register(p: Participant): void;
  /** Its parts, as scenarios and the test participant drive them. */
  parts: () => PlaygroundParts;
  /** Present with `workbench`: the flows and their state, as the website's flow-testing screen uses them. */
  workbench?: WorkbenchEngine;
  close(): Promise<void>;
}

export class ReservedIdError extends Error {}

const isLoopback = (req: IncomingMessage) => {
  const a = req.socket.remoteAddress ?? "";
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
};

function tokenMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value, null, 2));
};

export async function startPlayground(opts: PlaygroundOptions): Promise<Playground> {
  const state: StateDir = ensureDir(opts.stateDir);
  const routes = loadRouteTable();
  const specSha = routes.spec.sha256;
  const validator = new FdValidator(loadSchemaBundle(undefined, specSha));
  const codes = new ErrorCodes(loadErrorCatalogue(undefined, specSha));
  const templates = loadTemplates(undefined, specSha);
  const keys = loadKeys(state);
  // Personal data is masked in the evidence file; the in-memory log (the live console, on this machine) keeps the bodies as received.
  const evidence = new Evidence({ file: join(state.dir, "evidence.jsonl"), redact: maskExchange });
  /** The last scenario run against each issuer, for its report. */
  const scenarioRuns = new Map<string, ScenarioOutcome[]>();
  /** The last investor-app conformance pack run against each investor app, for its report. */
  const packRuns = new Map<string, PackCheck[]>();
  const registry = new MemoryRegistry();

  const tls = opts.insecureHttp ? undefined : ensureTls(state);
  // The identities' URIs need the port, so the server is created before the edge and listens first.
  let edge: FdEdge | undefined;
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    void route(req, res).catch((e) => {
      if (!res.headersSent) json(res, 500, { error: (e as Error).message });
    });
  };
  const server = tls ? createHttpsServer({ key: tls.key, cert: tls.cert }, handler) : createHttpServer(handler);
  await new Promise<void>((resolve) => server.listen(opts.port ?? 7443, opts.host ?? "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = (opts.publicOrigin ?? `${tls ? "https" : "http"}://localhost:${port}`).replace(/\/+$/, "");

  const identityOf = (role: Role): Identity => ({
    role,
    subscriberId: opts.subscriberIds?.[role] ?? WORKBENCH_IDS[role].subscriberId,
    uniqueKeyId: WORKBENCH_IDS[role].uniqueKeyId,
    privateKey: keys[role].privateKey,
    publicKey: keys[role].publicKey,
    uri: opts.workbench && API_SEGMENT[role] ? `${origin}${API_BASE}/${API_SEGMENT[role]}` : `${origin}${FD_BASE_PATH}/${SEGMENT_OF[role]}`,
  });
  const identities: Record<Role, Identity> = {
    DEPOSIT_ISSUER: identityOf("DEPOSIT_ISSUER"),
    INDEX: identityOf("INDEX"),
    INVESTOR_APP: identityOf("INVESTOR_APP"),
  };
  const clock = new TestClock();
  const issuer = new IssuerModel({ templates, codes, identity: identities.DEPOSIT_ISSUER, now: () => clock.now(), callbackDelayMs: opts.callbackDelayMs ?? 300, realisationDelayMs: opts.realisationDelayMs ?? 1000, ...(opts.vkycWindowMs !== undefined ? { vkycWindowMs: opts.vkycWindowMs } : {}) });
  const simulator = new Simulator({ templates, routes, issuer, callbackDelayMs: opts.callbackDelayMs ?? 300 });
  for (const id of Object.values(identities)) {
    registry.put({ subscriber_id: id.subscriberId, ukId: id.uniqueKeyId, signing_public_key: id.publicKey, subscriber_url: id.uri, type: WORKBENCH_IDS[id.role].type, domain: "ONDC:FIS14:FD", status: "SUBSCRIBED" });
  }
  // The workbench's own subscriber ids are reserved: no participant may register, replace or delete them.
  const reserved = new Set(Object.values(identities).map((i) => i.subscriberId));
  let participants = loadParticipants(state).filter((p) => !reserved.has(p.subscriber_id));
  for (const p of participants) registry.put(p);
  const controlToken = loadControlToken(state);

  const upstream = opts.upstreamRegistry ? new HttpRegistry(opts.upstreamRegistry, { ttlMs: 0, insecureTls: opts.insecureOutboundTls ?? true }) : undefined;
  const lookups: Registry = upstream
    ? { lookup: async (id: string, uk?: string): Promise<RegistryRecord | undefined> => (await registry.lookup(id, uk)) ?? upstream.lookup(id, uk) }
    : registry;
  // FD on the website: a session's messages follow its validation settings (workbench/settings.ts).
  const policy: InboundPolicy | undefined = opts.workbench ? sessionPolicy((): WorkbenchEngine | undefined => workbench, (action: string): Promise<JvalTest[]> => validationRules(action)) : undefined;
  edge = new FdEdge({ routes, validator, codes, registry: lookups, identities, handler: simulator, evidence, insecureOutboundTls: opts.insecureOutboundTls ?? true, ...(policy ? { policy } : {}) });

  const certification = new Certification({
    dir: join(state.dir, "certification"),
    routes,
    validator,
    catalogue: loadCatalogue(),
    needs: SCENARIO_NEEDS,
    participant: (id) => {
      const p = participants.find((x) => x.subscriber_id === id);
      return p ? { role: p.role, ...(p.declaration ? { declaration: p.declaration } : {}) } : undefined;
    },
  });
  const parts = () => ({ edge: edge!, evidence, simulator, codes, registry, clock, identities, issuer, participants: () => participants, ...(issuer.workedPan ? { knownPan: issuer.workedPan } : {}) });
  const certCtx = { certification, parts, edge: () => edge!, evidence, simulator, routes: routes.routes, insecureTls: opts.insecureOutboundTls ?? true, dir: join(state.dir, "certification") };

  const register = (p: Participant) => {
    if (reserved.has(p.subscriber_id)) throw new ReservedIdError(`${p.subscriber_id} is the workbench's own subscriber id`);
    publicKeyObject(p.signing_public_key); // throws on a malformed key
    participants = [...participants.filter((x) => x.subscriber_id !== p.subscriber_id), p];
    saveParticipants(state, participants);
    registry.remove(p.subscriber_id);
    registry.put(p);
  };

  /** Registers a participant from a control-API body (also used by /control/sessions). */
  const registerFromBody = (b: JsonObject): { status: number; body: JsonObject } => {
    const reply = (status: number, body: JsonObject) => ({ status, body });
    const role = b["role"];
    if (role !== "INVESTOR_APP" && role !== "DEPOSIT_ISSUER") return reply(400, { error: "role must be INVESTOR_APP or DEPOSIT_ISSUER" });
    for (const k of ["subscriber_id", "ukId", "signing_public_key", "subscriber_url"]) {
      if (typeof b[k] !== "string" || (b[k] as string).trim() === "") return reply(400, { error: `${k} is required` });
    }
    const groups = b["actionGroups"];
    const known = new Set(routes.routes.map((r) => r.actionGroup));
    if (groups !== undefined && (!Array.isArray(groups) || groups.some((g) => typeof g !== "string" || !known.has(g)))) {
      return reply(400, { error: `actionGroups must be a list of ${[...known].sort().join(", ")}` });
    }
    const declaration = b["declaration"];
    if (declaration !== undefined) {
      const problems = certification.declarationProblems(declaration, String(b["subscriber_id"]), role);
      if (problems.length > 0) return reply(400, { error: `declaration: ${problems.join("; ")}` });
      const declared = [...new Set((declaration as Declaration).actionGroups)].sort();
      if (Array.isArray(groups) && JSON.stringify([...new Set(groups as string[])].sort()) !== JSON.stringify(declared)) return reply(400, { error: "actionGroups differs from the declaration's: give one or the other" });
    }
    const groupList = declaration !== undefined ? (declaration as Declaration).actionGroups : Array.isArray(groups) ? (groups as string[]) : [];
    const p: Participant = {
      ...(groupList.length > 0 ? { actionGroups: [...new Set(groupList)].sort() } : {}),
      ...(declaration !== undefined ? { declaration: declaration as Declaration } : {}),
      subscriber_id: String(b["subscriber_id"]),
      ukId: String(b["ukId"]),
      signing_public_key: String(b["signing_public_key"]),
      subscriber_url: String(b["subscriber_url"]).replace(/\/+$/, ""),
      role,
      type: role === "INVESTOR_APP" ? "BAP" : "BPP",
      domain: "ONDC:FIS14:FD",
      status: "SUBSCRIBED",
    };
    try {
      register(p);
    } catch (e) {
      if (e instanceof ReservedIdError) return reply(400, { error: e.message });
      return reply(400, { error: `signing_public_key: ${(e as Error).message}` });
    }
    const warning = p.subscriber_url!.startsWith("https://") ? undefined : "subscriber_url is not https://: every bap_uri / bpp_uri must be HTTPS, so messages naming it will fail the schema";
    return reply(200, { registered: p as unknown as JsonObject, ...(warning ? { warning } : {}) });
  };

  const workbenchRedis = opts.workbench ? new RedisClient(opts.workbench.redisUrl) : undefined;
  // FD's L1 rules for payload validation: from its build in automation-db, as the FD workbench reads its flows.
  const validationRules = ruleSource(opts.workbench?.dbUrl ? { url: opts.workbench.dbUrl, ...(opts.workbench.dbApiKey ? { apiKey: opts.workbench.dbApiKey } : {}) } : undefined, FD_DOMAIN, FD_VERSION);
  const workbench = opts.workbench
    ? new WorkbenchEngine({ redis: workbenchRedis!, ...(opts.workbench.dbUrl ? { db: { url: opts.workbench.dbUrl, ...(opts.workbench.dbApiKey ? { apiKey: opts.workbench.dbApiKey } : {}) } } : {}), parts, evidence, routes: routes.routes, ...(opts.workbench.directives ? { directives: opts.workbench.directives } : {}) })
    : undefined;
  // The workbench's own state (issuer, engine, replay store) kept in the shared Redis across a restart.
  const keeper = workbench ? new StateKeeper(workbenchRedis!, identities.DEPOSIT_ISSUER.subscriberId, { issuer, engine: workbench, edge: edge! }) : undefined;
  if (keeper) {
    try {
      if (await keeper.restore()) console.log(`  workbench state restored from Redis (FD_WORKBENCH_STATE::${identities.DEPOSIT_ISSUER.subscriberId})`);
    } catch (e) {
      console.error(`[workbench] could not restore the kept state: ${(e as Error).message}`);
    }
    evidence.onRecord(() => keeper.changed());
  }
  const sessions = new SessionStore(join(state.dir, "sessions"));
  const sessionCtx = { store: sessions, certification, evidence, participants: () => participants, register: registerFromBody, workbench: Object.values(identities).map((i) => ({ role: i.role, subscriber_id: i.subscriberId, subscriber_url: i.uri })) };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", origin);
    const path = url.pathname;
    if (opts.workbench && path.startsWith(`${API_BASE}/`)) {
      // The api-service paths the website shows: seller is the workbench's issuer, buyer its investor app.
      const [segment = "", ...rest] = path.slice(API_BASE.length + 1).split("/");
      if (segment === "test" && req.method === "POST" && rest.length === 1) {
        // The website's payload validation (api-service test/<action>), for FD.
        let body: unknown;
        try {
          body = JSON.parse((await readBody(req, 1 << 20)).toString("utf8"));
        } catch {
          body = undefined;
        }
        json(res, 200, await validatePayload({ routes: routes.routes, validator, codes, rules: validationRules }, decodeURIComponent(rest[0]!), body));
        return;
      }
      const role = (Object.keys(API_SEGMENT) as Role[]).find((r) => API_SEGMENT[r] === segment);
      if (role) {
        await edge!.handle(req, res, `/${SEGMENT_OF[role]}/${rest.join("/")}`, `${origin}${req.url ?? ""}`);
        return;
      }
    }
    if (path.startsWith(`${FD_BASE_PATH}/`)) {
      await edge!.handle(req, res, path.slice(FD_BASE_PATH.length), `${origin}${req.url ?? ""}`);
      return;
    }
    if (req.method === "POST" && /^\/registry\/(v2\.0\/)?lookup\/?$/.test(path)) {
      let q: { subscriber_id?: string; ukId?: string; unique_key_id?: string } = {};
      try {
        q = JSON.parse((await readBody(req, 1 << 20)).toString("utf8"));
      } catch {
        json(res, 400, { error: "body must be JSON: {subscriber_id, ukId}" });
        return;
      }
      const ukId = q.ukId ?? q.unique_key_id;
      const found = registry.all().filter((r) => r.subscriber_id === q.subscriber_id && (ukId === undefined || r.ukId === ukId));
      json(res, 200, found);
      return;
    }
    if (path.startsWith("/cert/") || path.startsWith("/golive/")) {
      // Verification and go-live are public; issuing and appeals need the control token.
      const given = typeof req.headers["x-fd-control-token"] === "string" ? req.headers["x-fd-control-token"] : "";
      const body = async () => JSON.parse((await readBody(req, 1 << 20)).toString("utf8") || "{}") as JsonObject;
      if (await certificationRoute(certCtx, req.method ?? "GET", path, url, tokenMatches(given, controlToken), body, (status, b) => json(res, status, b))) return;
    }
    if (path.startsWith("/control/")) {
      await control(req, res, path.slice("/control".length), url);
      return;
    }
    if (path === "/" || path === "/index.html") {
      // The control token is embedded only for a browser on this machine; anyone else types it in.
      const html = readFileSync(UI, "utf8").replace("__FD_CONTROL_TOKEN__", isLoopback(req) ? controlToken : "");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(html);
      return;
    }
    json(res, 404, { error: `nothing at ${path}` });
  }

  async function control(req: IncomingMessage, res: ServerResponse, sub: string, url: URL): Promise<void> {
    const method = req.method ?? "GET";
    // Everything but the public description needs the control token: header, or ?token= for an EventSource or a link.
    if (!(method === "GET" && sub === "/info")) {
      const given = typeof req.headers["x-fd-control-token"] === "string" ? req.headers["x-fd-control-token"] : (url.searchParams.get("token") ?? "");
      if (!tokenMatches(given, controlToken)) return json(res, 401, { error: "the control API needs the playground's control token (X-FD-Control-Token header, or ?token=)" });
    }
    const bodyOf = async () => JSON.parse((await readBody(req, 16 << 20)).toString("utf8") || "{}") as JsonObject;
    if (await certificationRoute(certCtx, method, `/control${sub}`, url, true, bodyOf, (status, b) => json(res, status, b))) return;
    if (await sessionRoute(sessionCtx, method, sub, url, bodyOf, (status, b) => json(res, status, b))) return;
    if (workbench && sub.startsWith("/workbench/")) {
      await workbenchRoute(workbench, method, sub.slice("/workbench".length), url, bodyOf, (status, b) => json(res, status, b), (sessionId, body, userId) => generateReport({ engine: workbench, routes: routes.routes, validator, rules: validationRules, ...(opts.workbench?.dbUrl ? { db: { url: opts.workbench.dbUrl, ...(opts.workbench.dbApiKey ? { apiKey: opts.workbench.dbApiKey } : {}) } } : {}) }, sessionId, body, userId));
      return;
    }
    if (method === "GET" && sub === "/info") {
      json(res, 200, {
        spec: routes.spec,
        release: edge!.release,
        origin,
        registry: { lookup: `${origin}/registry/v2.0/lookup` },
        tls: tls ? { certificate: tls.certPath } : null,
        workbench: Object.values(identities).map((i) => ({ role: i.role, subscriber_id: i.subscriberId, ukId: i.uniqueKeyId, signing_public_key: i.publicKey, subscriber_url: i.uri })),
      });
      return;
    }
    if (sub === "/participants") {
      if (method === "GET") return json(res, 200, participants);
      if (method === "POST") {
        const r = registerFromBody(await bodyOf());
        return json(res, r.status, r.body);
      }
    }
    const del = /^\/participants\/([^/]+)$/.exec(sub);
    if (del && method === "DELETE") {
      const id = decodeURIComponent(del[1]!);
      if (reserved.has(id)) return json(res, 400, { error: `${id} is the workbench's own subscriber id` });
      participants = participants.filter((p) => p.subscriber_id !== id);
      saveParticipants(state, participants);
      registry.remove(id);
      return json(res, 200, { removed: id });
    }
    if (method === "GET" && sub === "/actions") {
      return json(
        res,
        200,
        routes.routes.map((r) => ({
          action: r.action,
          kind: r.kind,
          method: r.method,
          path: r.path,
          mode: r.mode,
          sender: r.sender,
          receiver: r.receiver,
          pathParams: r.pathParams,
          request: templates.templates[r.action]?.request?.source ?? null,
          response: templates.templates[r.action]?.response?.source ?? null,
        })),
      );
    }
    const compose = /^\/compose\/([a-z0-9_]+)$/.exec(sub);
    if (compose && method === "GET") {
      try {
        return json(res, 200, simulator.compose(compose[1]!));
      } catch (e) {
        return json(res, 404, { error: (e as Error).message });
      }
    }
    if (method === "POST" && sub === "/send") {
      const b = await bodyOf();
      const action = String(b["action"] ?? "");
      let r;
      try {
        r = edge!.route(action);
      } catch {
        return json(res, 400, { error: `no action ${action}` });
      }
      if (r.sender === "INDEX" || !identities[r.sender]) return json(res, 400, { error: `the workbench cannot send ${action}` });
      const to = participants.find((p) => p.subscriber_id === b["to"]);
      if (!to) return json(res, 400, { error: `no registered participant ${String(b["to"])}` });
      if (to.role !== r.receiver) return json(res, 400, { error: `${action} goes to a ${r.receiver}; ${to.subscriber_id} is registered as ${to.role}` });
      const params = (b["params"] as Record<string, string> | undefined) ?? {};
      const missing = r.pathParams.filter((p) => !params[p]);
      if (missing.length > 0) return json(res, 400, { error: `path parameters needed: ${missing.join(", ")}` });
      if (r.kind === "callback") return json(res, 400, { error: `${action} is a callback; the workbench sends it in reply to a request` });
      const body = r.method === "POST" ? ((b["body"] as JsonObject | undefined) ?? simulator.compose(action, params)) : {};
      const exchange: Exchange = await edge!.send(r.sender, { action, toUri: to.subscriber_url!, toSubscriberId: to.subscriber_id, body, params });
      return json(res, 200, exchange);
    }
    if (method === "GET" && sub === "/scenarios") {
      return json(res, 200, { coverage: coverageCounts(), playable: playable(), scenarios: loadCatalogue() });
    }
    if (method === "POST" && sub === "/scenarios/run") {
      // {"numbers": [17, 34], "to": "<issuer subscriber_id>", "knownPan": "<PAN it holds>"}; all optional (default: every playable scenario, the playground's own issuer).
      const b = await bodyOf();
      const numbers = Array.isArray(b["numbers"]) ? (b["numbers"] as unknown[]).map(Number) : undefined;
      try {
        const target = scenarioTarget({ edge: edge!, evidence, simulator, codes, registry, clock, identities, participants: () => participants, ...(issuer.workedPan ? { knownPan: issuer.workedPan } : {}) }, typeof b["to"] === "string" ? (b["to"] as string) : undefined);
        // A participant issuer names a PAN it holds a relationship for, for scenario 2.
        if (typeof b["knownPan"] === "string" && target.issuer.subscriberId !== identities.DEPOSIT_ISSUER.subscriberId) target.knownPan = b["knownPan"] as string;
        const results = await runScenarios(target, numbers);
        scenarioRuns.set(target.issuer.subscriberId, results);
        return json(res, 200, { issuer: target.issuer, results });
      } catch (e) {
        return json(res, 400, { error: (e as Error).message });
      }
    }
    if (method === "POST" && sub === "/sweep") {
      // {"to": "<issuer subscriber_id>", "groups"?: [...], "pan"?: "..."}: this playground's investor app sends the
      // coverage journey (every request of the groups) to that issuer. How a pretend investor app drives its own
      // requests during a certification run at another workbench.
      const b = await bodyOf();
      if (typeof b["to"] !== "string" || !b["to"]) return json(res, 400, { error: 'send {"to": "<issuer subscriber_id>"}' });
      const known = [...new Set(routes.routes.map((r) => r.actionGroup))].sort();
      const groups = Array.isArray(b["groups"]) ? (b["groups"] as unknown[]).map(String) : known.filter((g) => g !== "DISCOVERY");
      if (groups.some((g) => !known.includes(g))) return json(res, 400, { error: `groups must be some of ${known.join(", ")}` });
      try {
        const target = scenarioTarget({ edge: edge!, evidence, simulator, codes, registry, clock, identities, participants: () => participants }, b["to"] as string);
        const steps = await runSweep(target, { groups, etb: true, ...(typeof b["pan"] === "string" ? { pan: b["pan"] as string } : {}) });
        return json(res, 200, { issuer: target.issuer, groups, steps });
      } catch (e) {
        return json(res, 400, { error: (e as Error).message });
      }
    }
    if (method === "POST" && sub === "/investor-app/run") {
      // {"to": "<investor app subscriber_id>"}: the workbench, as issuer, sends webhooks to it. Default: the playground's own investor app.
      const b = await bodyOf();
      const own = identities.INVESTOR_APP;
      let app = { subscriberId: own.subscriberId, uri: own.uri };
      if (typeof b["to"] === "string" && b["to"] !== own.subscriberId) {
        const found = participants.find((x) => x.subscriber_id === b["to"]);
        if (!found) return json(res, 400, { error: `no registered participant ${String(b["to"])}` });
        if (found.role !== "INVESTOR_APP") return json(res, 400, { error: `${String(b["to"])} is registered as ${found.role}; the pack runs against an investor app` });
        app = { subscriberId: found.subscriber_id, uri: found.subscriber_url! };
      }
      const results = await runInvestorAppChecks({ edge: edge!, evidence, simulator, codes, app, insecureTls: opts.insecureOutboundTls ?? true });
      packRuns.set(app.subscriberId, results);
      return json(res, 200, { investorApp: app, results });
    }
    if (method === "GET" && (sub === "/report" || sub === "/report.html")) {
      // ?participant=<subscriber_id>[&since=<seq>]: the judge's verdict on what that participant exchanged with the workbench.
      const participant = url.searchParams.get("participant") ?? "";
      const own = Object.values(identities).find((i) => i.subscriberId === participant);
      const registered = participants.find((x) => x.subscriber_id === participant);
      const role = own ? (own.role === "INVESTOR_APP" ? "INVESTOR_APP" : "DEPOSIT_ISSUER") : registered?.role;
      if (!role) return json(res, 400, { error: `name a registered participant: ?participant=<subscriber_id> (${participant || "none given"} is not one)` });
      const since = Number(url.searchParams.get("since") ?? 0);
      const exchanges = evidence.since(since);
      const scenarios = scenarioRuns.get(participant);
      const investorAppChecks = packRuns.get(participant);
      const asked = url.searchParams.get("groups");
      const actionGroups = asked ? asked.split(",").map((g) => g.trim()).filter(Boolean) : registered?.actionGroups;
      const verdict = judge({ exchanges, participant, role, routes: routes.routes, ...(actionGroups ? { actionGroups } : {}), ...(scenarios ? { scenarios } : {}), ...(investorAppChecks ? { investorAppChecks } : {}) });
      const input = { verdict, exchanges, ...(scenarios ? { scenarios } : {}), specVersion: routes.spec.version };
      if (sub === "/report.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(reportHtml(input));
        return;
      }
      return json(res, 200, reportJson(input));
    }
    if (sub === "/clock") {
      // The issuer's business clock. POST {"advance": "PT46M"} or {"advanceMs": n} moves it on; {"reset": true} returns to real time.
      if (method === "POST") {
        const b = await bodyOf();
        try {
          if (b["reset"] === true) clock.reset();
          else if (typeof b["advance"] === "string") clock.advance(TestClock.durationMs(b["advance"] as string));
          else if (typeof b["advanceMs"] === "number") clock.advance(b["advanceMs"] as number);
          else return json(res, 400, { error: 'send {"advance": "PT46M"}, {"advanceMs": 2760000} or {"reset": true}' });
        } catch (e) {
          return json(res, 400, { error: (e as Error).message });
        }
      }
      if (method === "GET" || method === "POST") return json(res, 200, { now: istTimestamp(clock.now()), offsetMs: clock.offset });
    }
    if (method === "GET" && sub === "/exchanges") {
      return json(res, 200, evidence.since(Number(url.searchParams.get("since") ?? 0)));
    }
    if (method === "GET" && sub === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": connected\n\n");
      const off = evidence.onRecord((e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
      req.on("close", off);
      return;
    }
    json(res, 404, { error: `no control endpoint ${method} ${sub}` });
  }

  return {
    origin,
    server,
    edge,
    registry,
    evidence,
    simulator,
    issuer,
    clock,
    identities,
    routes,
    ...(tls ? { certPath: tls.certPath } : {}),
    controlToken,
    register,
    parts,
    ...(workbench ? { workbench } : {}),
    close: async () => {
      await keeper?.flush();
      await new Promise<void>((resolve) => {
        edge!.close();
        workbenchRedis?.close();
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}
