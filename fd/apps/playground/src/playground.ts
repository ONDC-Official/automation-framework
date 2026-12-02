/**
 * The composition root: builds the workbench's parts once and wires them to two doors.
 *
 * - Door 1, the protocol (http/protocol.ts): the website's api-service paths and the FD paths, through fd-edge.
 * - Door 2, the control API (http/control.ts): a token gate, then routers. The workbench's own
 *   (http/core.ts, workbench/routes.ts) and the standalone console's (lab/).
 * - The mock Registry's lookup (http/registry.ts) and the public certificate checks (lab/certification.ts).
 *
 * Nothing here handles a request itself; each part is in its own module.
 */
import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { FdEdge, Evidence, FD_BASE_PATH, HttpRegistry, MemoryRegistry, SEGMENT_OF } from "@ondc-fd/fd-edge";
import type { Identity, InboundPolicy, Registry, RegistryRecord } from "@ondc-fd/fd-edge";
import { ErrorCodes, loadErrorCatalogue } from "@ondc-fd/fd-errors";
import type { Role, RouteTable } from "@ondc-fd/fd-routes";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { FdValidator, loadSchemaBundle } from "@ondc-fd/fd-schemas";
import { IssuerModel, Simulator, TestClock } from "@ondc-fd/fd-simulator";
import { loadTemplates } from "@ondc-fd/fd-templates";
import { loadCatalogue, SCENARIO_NEEDS } from "@ondc-fd/fd-scenarios";
import { Certification } from "@ondc-fd/fd-certification";
import { maskExchange } from "@ondc-fd/fd-judge";
import { controlApi } from "./http/control.ts";
import type { ControlRouter } from "./http/control.ts";
import { coreRouter } from "./http/core.ts";
import { protocolRoute } from "./http/protocol.ts";
import { registryRoute } from "./http/registry.ts";
import { json, readJson, tokenHeader, tokenMatches } from "./http/util.ts";
import { certificationRoute } from "./lab/certification.ts";
import { consolePage, consoleRouter } from "./lab/console.ts";
import type { PlaygroundParts } from "./lab/scenarios.ts";
import { SessionStore, sessionRoute } from "./lab/sessions.ts";
import { ParticipantDirectory } from "./registration.ts";
import type { Participant, StateDir } from "./state.ts";
import { ensureDir, ensureTls, loadControlToken, loadKeys } from "./state.ts";
import { RedisClient } from "./workbench/redis.ts";
import { WorkbenchEngine } from "./workbench/engine.ts";
import type { Directives } from "./workbench/directives.ts";
import { workbenchRoute, API_BASE, API_SEGMENT, FD_DOMAIN, FD_VERSION } from "./workbench/routes.ts";
import { ruleSource } from "./workbench/validate.ts";
import { StateKeeper } from "./workbench/keeper.ts";
import { generateReport } from "./workbench/report/index.ts";
import { sessionPolicy } from "./workbench/settings.ts";
import type { JvalTest } from "./workbench/jval.ts";

export { ReservedIdError } from "./registration.ts";

export const WORKBENCH_IDS: Record<Role, { subscriberId: string; uniqueKeyId: string; type: string }> = {
  DEPOSIT_ISSUER: { subscriberId: "issuer.fd-workbench.local", uniqueKeyId: "wb-issuer-1", type: "BPP" },
  INDEX: { subscriberId: "index.fd-workbench.local", uniqueKeyId: "wb-index-1", type: "BPP" },
  INVESTOR_APP: { subscriberId: "investor-app.fd-workbench.local", uniqueKeyId: "wb-investor-app-1", type: "BAP" },
};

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

export async function startPlayground(opts: PlaygroundOptions): Promise<Playground> {
  // ── The spec's artefacts and the workbench's own state ─────────────────────────────────────
  const state: StateDir = ensureDir(opts.stateDir);
  const routes = loadRouteTable();
  const specSha = routes.spec.sha256;
  const validator = new FdValidator(loadSchemaBundle(undefined, specSha));
  const codes = new ErrorCodes(loadErrorCatalogue(undefined, specSha));
  const templates = loadTemplates(undefined, specSha);
  const keys = loadKeys(state);
  // Personal data is masked in the evidence file; the in-memory log (the live console, on this machine) keeps the bodies as received.
  const evidence = new Evidence({ file: join(state.dir, "evidence.jsonl"), redact: maskExchange });
  const registry = new MemoryRegistry();
  const insecureTls = opts.insecureOutboundTls ?? true;
  const db = opts.workbench?.dbUrl ? { url: opts.workbench.dbUrl, ...(opts.workbench.dbApiKey ? { apiKey: opts.workbench.dbApiKey } : {}) } : undefined;

  // ── The server: it listens first, since the identities' URIs need its port ─────────────────
  const tls = opts.insecureHttp ? undefined : ensureTls(state);
  let dispatch = async (_req: IncomingMessage, res: ServerResponse): Promise<void> => json(res, 503, { error: "the playground is starting" });
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    void dispatch(req, res).catch((e) => {
      if (!res.headersSent) json(res, 500, { error: (e as Error).message });
    });
  };
  const server = tls ? createHttpsServer({ key: tls.key, cert: tls.cert }, handler) : createHttpServer(handler);
  await new Promise<void>((resolve) => server.listen(opts.port ?? 7443, opts.host ?? "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = (opts.publicOrigin ?? `${tls ? "https" : "http"}://localhost:${port}`).replace(/\/+$/, "");

  // ── The workbench's three identities, in its own Registry ─────────────────────────────────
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
  for (const id of Object.values(identities)) {
    registry.put({ subscriber_id: id.subscriberId, ukId: id.uniqueKeyId, signing_public_key: id.publicKey, subscriber_url: id.uri, type: WORKBENCH_IDS[id.role].type, domain: "ONDC:FIS14:FD", status: "SUBSCRIBED" });
  }

  // ── Participants, and the certification service that checks their declarations ─────────────
  const directory: ParticipantDirectory = new ParticipantDirectory({
    state,
    registry,
    reserved: new Set(Object.values(identities).map((i) => i.subscriberId)),
    actionGroups: new Set(routes.routes.map((r) => r.actionGroup)),
    declarationProblems: (d, id, role) => certification.declarationProblems(d, id, role),
  });
  const certification = new Certification({
    dir: join(state.dir, "certification"),
    routes,
    validator,
    catalogue: loadCatalogue(),
    needs: SCENARIO_NEEDS,
    participant: (id) => {
      const p = directory.find(id);
      return p ? { role: p.role, ...(p.declaration ? { declaration: p.declaration } : {}) } : undefined;
    },
  });
  const controlToken = loadControlToken(state);

  // ── The counterparty: the issuer bank, the simulator (index, templates) and the edge ───────
  const clock = new TestClock();
  const issuer = new IssuerModel({ templates, codes, identity: identities.DEPOSIT_ISSUER, now: () => clock.now(), callbackDelayMs: opts.callbackDelayMs ?? 300, realisationDelayMs: opts.realisationDelayMs ?? 1000, ...(opts.vkycWindowMs !== undefined ? { vkycWindowMs: opts.vkycWindowMs } : {}) });
  const simulator = new Simulator({ templates, routes, issuer, callbackDelayMs: opts.callbackDelayMs ?? 300 });
  const upstream = opts.upstreamRegistry ? new HttpRegistry(opts.upstreamRegistry, { ttlMs: 0, insecureTls }) : undefined;
  const lookups: Registry = upstream
    ? { lookup: async (id: string, uk?: string): Promise<RegistryRecord | undefined> => (await registry.lookup(id, uk)) ?? upstream.lookup(id, uk) }
    : registry;
  // FD on the website: a session's messages follow its validation settings (workbench/settings.ts).
  const policy: InboundPolicy | undefined = opts.workbench ? sessionPolicy((): WorkbenchEngine | undefined => workbench, (action: string): Promise<JvalTest[]> => validationRules(action)) : undefined;
  const edge = new FdEdge({ routes, validator, codes, registry: lookups, identities, handler: simulator, evidence, insecureOutboundTls: insecureTls, ...(policy ? { policy } : {}) });
  const parts = (): PlaygroundParts => ({ edge, evidence, simulator, codes, registry, clock, identities, issuer, participants: directory.list, ...(issuer.workedPan ? { knownPan: issuer.workedPan } : {}) });

  // ── FD on the website: the flow engine, its L1 rules, and its state kept in Redis ──────────
  const workbenchRedis = opts.workbench ? new RedisClient(opts.workbench.redisUrl) : undefined;
  // FD's L1 rules for payload validation: from its build in automation-db, as the FD workbench reads its flows.
  const validationRules = ruleSource(db, FD_DOMAIN, FD_VERSION);
  const workbench = opts.workbench
    ? new WorkbenchEngine({ redis: workbenchRedis!, ...(db ? { db } : {}), parts, evidence, routes: routes.routes, ...(opts.workbench.directives ? { directives: opts.workbench.directives } : {}) })
    : undefined;
  // The workbench's own state (issuer, engine, replay store) kept in the shared Redis across a restart.
  const keeper = workbench ? new StateKeeper(workbenchRedis!, identities.DEPOSIT_ISSUER.subscriberId, { issuer, engine: workbench, edge }) : undefined;
  if (keeper) {
    try {
      if (await keeper.restore()) console.log(`  workbench state restored from Redis (FD_WORKBENCH_STATE::${identities.DEPOSIT_ISSUER.subscriberId})`);
    } catch (e) {
      console.error(`[workbench] could not restore the kept state: ${(e as Error).message}`);
    }
    evidence.onRecord(() => keeper.changed());
  }

  // ── The doors ───────────────────────────────────────────────────────────────────────────────
  const certCtx = { certification, parts, edge: () => edge, evidence, simulator, routes: routes.routes, insecureTls, dir: join(state.dir, "certification") };
  const sessionCtx = { store: new SessionStore(join(state.dir, "sessions")), certification, evidence, participants: directory.list, register: directory.registerFromBody, workbench: Object.values(identities).map((i) => ({ role: i.role, subscriber_id: i.subscriberId, subscriber_url: i.uri })) };
  const routers: ControlRouter[] = [
    (c) => certificationRoute(certCtx, c.method, `/control${c.sub}`, c.url, true, c.body, c.reply),
    (c) => sessionRoute(sessionCtx, c.method, c.sub, c.url, c.body, c.reply),
  ];
  if (workbench) {
    routers.push(async (c) => {
      if (!c.sub.startsWith("/workbench/")) return false;
      await workbenchRoute(workbench, c.method, c.sub.slice("/workbench".length), c.url, c.body, c.reply, (sessionId, body, userId) => generateReport({ engine: workbench, routes: routes.routes, validator, rules: validationRules, ...(db ? { db } : {}) }, sessionId, body, userId));
      return true;
    });
  }
  routers.push(coreRouter({ origin, routes, templates, edge: () => edge, evidence, simulator, clock, identities, directory, ...(tls ? { certPath: tls.certPath } : {}) }));
  routers.push(consoleRouter({ routes, parts, insecureTls }));
  const control = controlApi(controlToken, routers);
  const protocol = { edge: () => edge, origin, ...(opts.workbench ? { validation: { routes: routes.routes, validator, codes, rules: validationRules } } : {}) };

  dispatch = async (req, res) => {
    const url = new URL(req.url ?? "/", origin);
    const path = url.pathname;
    if (await protocolRoute(protocol, req, res, path)) return;
    if (await registryRoute(registry, req, res, path)) return;
    if (path.startsWith("/cert/") || path.startsWith("/golive/")) {
      // Verification and go-live are public; issuing and appeals need the control token.
      if (await certificationRoute(certCtx, req.method ?? "GET", path, url, tokenMatches(tokenHeader(req), controlToken), () => readJson(req, 1 << 20), (status, b) => json(res, status, b))) return;
    }
    if (path.startsWith("/control/")) return control(req, res, path.slice("/control".length), url);
    if (path === "/" || path === "/index.html") return consolePage(req, res, controlToken);
    json(res, 404, { error: `nothing at ${path}` });
  };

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
    register: directory.register,
    parts,
    ...(workbench ? { workbench } : {}),
    close: async () => {
      await keeper?.flush();
      await new Promise<void>((resolve) => {
        edge.close();
        workbenchRedis?.close();
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}
