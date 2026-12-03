import { timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { FdTransport, Evidence, FD_BASE_PATH, HttpRegistry, MemoryRegistry, readBody, SEGMENT_OF } from "@ondc-fd/fd-transport";
import type { Identity, JsonObject, Registry, RegistryRecord } from "@ondc-fd/fd-transport";
import { ErrorCodes, loadErrorCatalogue } from "@ondc-fd/fd-errors";
import type { Role, RouteTable } from "@ondc-fd/fd-routes";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { FdValidator, loadSchemaBundle } from "@ondc-fd/fd-schemas";
import { IssuerModel, Simulator, TestClock } from "@ondc-fd/fd-issuer-model";
import { loadTemplates } from "@ondc-fd/fd-templates";
import type { Templates } from "@ondc-fd/fd-templates";
import { loadCatalogue, SCENARIO_NEEDS } from "@ondc-fd/fd-scenarios";
import { Certification } from "@ondc-fd/fd-certification";
import { certificationRoute } from "./certification/certification-routes.ts";
import { SessionStore, sessionRoute } from "./certification/sessions.ts";
import { RedisCache } from "./cache/redis-cache.ts";
import { WorkbenchMemory } from "./fd-mock-service/index.ts";
import { WorkbenchCache } from "./fd-mock-service/index.ts";
import { FlowLoader } from "./fd-mock-service/index.ts";
import { FlowProcessor } from "./fd-mock-service/index.ts";
import { Recorder } from "./fd-api-service/index.ts";
import { SerialQueue } from "./utils/serial-queue.ts";
import type { Directives } from "./fd-mock-service/index.ts";
import { workbenchRoute } from "./fd-mock-service/index.ts";
import { ParticipantRegistry } from "./fd-registry/index.ts";
import { reportRoute } from "./fd-report-service/index.ts";
import { API_BASE, API_SEGMENT, FD_DOMAIN, FD_VERSION, WORKBENCH_IDS } from "./constants.ts";
import { ruleSource, validatePayload } from "./fd-api-service/index.ts";
import { StateSnapshot } from "./state/state-snapshot.ts";
import { generateReport } from "./fd-report-service/index.ts";
import { sessionPolicy } from "./fd-api-service/index.ts";
import type { InboundPolicy } from "@ondc-fd/fd-transport";
import type { JvalTest } from "./validations/index.ts";
import type { WorkbenchParts } from "./workbench-parts.ts";
import { maskExchange } from "@ondc-fd/fd-judge";
import type { Participant, StateDir } from "./state/state-dir.ts";
import { ensureDir, ensureTls, loadControlToken, loadKeys } from "./state/state-dir.ts";

/**
 * A plug-in that adds routes to a running workbench. The workbench itself needs none: the website
 * path, the Registry and the control API it uses are all here. The developer tools (the console,
 * sending by hand, scenarios, the coverage sweep, the investor-app pack, the judge's report, the
 * test clock) are a separate app, apps/fd-lab, which passes itself here when started with `npm run lab`.
 */
export interface WorkbenchExtension {
  /** The page at `/` (and `/index.html`); true when it answered. */
  page?(req: IncomingMessage, res: ServerResponse, wb: Workbench): boolean | Promise<boolean>;
  /** A `/control/*` call the workbench has no answer for, after the control token was checked; true when it answered. */
  control?(call: ControlCall, wb: Workbench): Promise<boolean>;
}

/** One `/control/*` call, as an extension gets it. */
export interface ControlCall {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  /** The path after `/control`, e.g. `/send`. */
  sub: string;
  url: URL;
  /** The request body as JSON (`{}` when empty). */
  body(): Promise<JsonObject>;
  reply(status: number, value: unknown): void;
}

export interface WorkbenchOptions {
  /** State directory: keys, TLS, participants, evidence log. */
  stateDir: string;
  port?: number;
  host?: string;
  /** The origin counterparties use to reach the workbench. Defaults to https://localhost:<port>. */
  publicOrigin?: string;
  /** Serve plain HTTP instead of HTTPS (the spec requires https URIs, so counterparties' bodies will fail the schema). */
  insecureHttp?: boolean;
  /** Delay before a callback is sent, ms. */
  callbackDelayMs?: number;
  /** The issuer's VKYC window for scripted transactions (FD on the Beckn workbench); default 30 s. */
  vkycWindowMs?: number;
  /** Delay before an accepted payment is realised and the deposit booked, ms. */
  realisationDelayMs?: number;
  /** Accept self-signed certificates when calling counterparties. Default true: the workbench is local. */
  insecureOutboundTls?: boolean;
  /**
   * Other subscriber ids for the workbench's roles. Only for running a second workbench as a
   * participant against the first (tests); a workbench keeps WORKBENCH_IDS.
   */
  subscriberIds?: Partial<Record<Role, string>>;
  /**
   * Another Registry's lookup URL, consulted when a subscriber is not in this workbench's own.
   * Lets a second workbench act as a participant that trusts the first one's Registry.
   */
  upstreamRegistry?: string;
  /**
   * FD on the Beckn workbench: the shared Redis the website's sessions live in, and automation-db
   * for payloads. With it the workbench serves its issuer and investor app at the api-service
   * paths the website shows (`<origin>/api-service/ONDC:FIS14:FD/<version>/seller` and `/buyer`)
   * and answers the website's flow calls (fd-mock-service), recording every message (fd-api-service).
   */
  /** `directives`: the flows' directives, fixed (tests); otherwise read from FD's build in automation-db (`dbUrl`). */
  workbench?: { redisUrl: string; dbUrl?: string; dbApiKey?: string; directives?: Directives };
  /** Plug-ins adding routes (apps/fd-lab's developer tools). None: the workbench alone. */
  extensions?: WorkbenchExtension[];
}

export interface Workbench {
  origin: string;
  server: Server;
  edge: FdTransport;
  registry: MemoryRegistry;
  evidence: Evidence;
  simulator: Simulator;
  issuer: IssuerModel;
  /** The issuer's business clock, which scenarios move forward. */
  clock: TestClock;
  identities: Record<Role, Identity>;
  routes: RouteTable;
  /** The spec's request and response templates, by action. */
  templates: Templates;
  certPath?: string;
  /** Required on every /control/* call but GET /control/info. Kept in <state>/control-token. */
  controlToken: string;
  register(p: Participant): void;
  /** Its parts, as scenarios and the test participant drive them. */
  parts: () => WorkbenchParts;
  /** Present with `workbench`: the flows (fd-mock-service), as the website's flow-testing screen uses them. */
  flows?: FlowProcessor;
  /** Present with `workbench`: the recording of every message of a website session (fd-api-service). */
  recorder?: Recorder;
  /** Present with `workbench`: what the flows remember beyond Redis, kept across a restart. */
  memory?: WorkbenchMemory;
  close(): Promise<void>;
}

function tokenMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value, null, 2));
};

export async function startWorkbench(opts: WorkbenchOptions): Promise<Workbench> {
  const state: StateDir = ensureDir(opts.stateDir);
  const routes = loadRouteTable();
  const specSha = routes.spec.sha256;
  const validator = new FdValidator(loadSchemaBundle(undefined, specSha));
  const codes = new ErrorCodes(loadErrorCatalogue(undefined, specSha));
  const templates = loadTemplates(undefined, specSha);
  const keys = loadKeys(state);
  // Personal data is masked in the evidence file; the in-memory log (fd-lab's live console, on this machine) keeps the bodies as received.
  const evidence = new Evidence({ file: join(state.dir, "evidence.jsonl"), redact: maskExchange });
  const extensions = opts.extensions ?? [];
  // The workbench as extensions see it; set once it is built, before any request can reach them.
  let self: Workbench | undefined;

  const tls = opts.insecureHttp ? undefined : ensureTls(state);
  // The identities' URIs need the port, so the server is created before the edge and listens first.
  let edge: FdTransport | undefined;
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
  // The mock Registry: the workbench's own records (their ids reserved) and the participants registered with it.
  const participantRegistry: ParticipantRegistry = new ParticipantRegistry({
    state,
    own: Object.values(identities).map((id) => ({ subscriber_id: id.subscriberId, ukId: id.uniqueKeyId, signing_public_key: id.publicKey, subscriber_url: id.uri, type: WORKBENCH_IDS[id.role].type, domain: "ONDC:FIS14:FD", status: "SUBSCRIBED" })),
    routes: routes.routes,
    declarationProblems: (declaration, subscriberId, role) => certification.declarationProblems(declaration, subscriberId, role as "INVESTOR_APP" | "DEPOSIT_ISSUER"),
  });
  const registry = participantRegistry.records;
  const controlToken = loadControlToken(state);

  const upstream = opts.upstreamRegistry ? new HttpRegistry(opts.upstreamRegistry, { ttlMs: 0, insecureTls: opts.insecureOutboundTls ?? true }) : undefined;
  const lookups: Registry = upstream
    ? { lookup: async (id: string, uk?: string): Promise<RegistryRecord | undefined> => (await registry.lookup(id, uk)) ?? upstream.lookup(id, uk) }
    : registry;
  // FD on the website: a session's messages follow its validation settings (fd-api-service/session-validations.ts).
  const policy: InboundPolicy | undefined = opts.workbench ? sessionPolicy((): Recorder | undefined => recorder, (action: string): Promise<JvalTest[]> => validationRules(action)) : undefined;
  edge = new FdTransport({ routes, validator, codes, registry: lookups, identities, handler: simulator, evidence, insecureOutboundTls: opts.insecureOutboundTls ?? true, ...(policy ? { policy } : {}) });

  const certification: Certification = new Certification({
    dir: join(state.dir, "certification"),
    routes,
    validator,
    catalogue: loadCatalogue(),
    needs: SCENARIO_NEEDS,
    participant: (id) => {
      const p = participantRegistry.list().find((x) => x.subscriber_id === id);
      return p ? { role: p.role, ...(p.declaration ? { declaration: p.declaration } : {}) } : undefined;
    },
  });
  const parts = () => ({ edge: edge!, evidence, simulator, codes, registry, clock, identities, issuer, participants: () => participantRegistry.list(), ...(issuer.workedPan ? { knownPan: issuer.workedPan } : {}) });
  const certCtx = { certification, parts, edge: () => edge!, evidence, simulator, routes: routes.routes, insecureTls: opts.insecureOutboundTls ?? true, dir: join(state.dir, "certification") };

  const workbenchRedis = opts.workbench ? new RedisCache(opts.workbench.redisUrl) : undefined;
  // FD's L1 rules for payload validation: from its build in automation-db, as the FD workbench reads its flows.
  const validationRules = ruleSource(opts.workbench?.dbUrl ? { url: opts.workbench.dbUrl, ...(opts.workbench.dbApiKey ? { apiKey: opts.workbench.dbApiKey } : {}) } : undefined, FD_DOMAIN, FD_VERSION);
  // FD on the Beckn workbench: the mock service's part (flows) and the api-service's part (recording), over the shared Redis.
  const workbenchDb = opts.workbench?.dbUrl ? { url: opts.workbench.dbUrl, ...(opts.workbench.dbApiKey ? { apiKey: opts.workbench.dbApiKey } : {}) } : undefined;
  const memory = opts.workbench ? new WorkbenchMemory() : undefined;
  const queue = new SerialQueue();
  const cache = memory ? new WorkbenchCache(workbenchRedis!, memory, () => identities) : undefined;
  const flowLoader = opts.workbench ? new FlowLoader({ ...(workbenchDb ? { db: workbenchDb } : {}), ...(opts.workbench.directives ? { directives: opts.workbench.directives } : {}) }) : undefined;
  const flows = cache && memory && flowLoader ? new FlowProcessor({ cache, memory, flows: flowLoader, queue, parts, routes: routes.routes }) : undefined;
  // Every message of a website session is recorded (and its flow moved on) from here; it listens to the evidence log.
  const recorder = cache && memory && flowLoader && flows ? new Recorder({ cache, memory, flows: flowLoader, processor: flows, queue, evidence, ...(workbenchDb ? { db: workbenchDb } : {}) }) : undefined;
  // The workbench's own state (issuer, flow memory, replay store) kept in the shared Redis across a restart.
  const keeper = memory ? new StateSnapshot(workbenchRedis!, identities.DEPOSIT_ISSUER.subscriberId, { issuer, memory, transport: edge! }) : undefined;
  if (keeper) {
    try {
      if (await keeper.restore()) console.log(`  workbench state restored from Redis (FD_WORKBENCH_STATE::${identities.DEPOSIT_ISSUER.subscriberId})`);
    } catch (e) {
      console.error(`[workbench] could not restore the kept state: ${(e as Error).message}`);
    }
    evidence.onRecord(() => keeper.changed());
  }
  const sessions = new SessionStore(join(state.dir, "sessions"));
  const sessionCtx = { store: sessions, certification, evidence, participants: () => participantRegistry.list(), register: (b: JsonObject) => participantRegistry.registerFromBody(b), workbench: Object.values(identities).map((i) => ({ role: i.role, subscriber_id: i.subscriberId, subscriber_url: i.uri })) };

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
      const found = participantRegistry.lookup(q.subscriber_id, ukId);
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
    if ((path === "/" || path === "/index.html") && self) {
      // No page of its own: fd-lab's console, when the workbench was started with it.
      for (const x of extensions) if (x.page && (await x.page(req, res, self))) return;
    }
    json(res, 404, { error: `nothing at ${path}` });
  }

  async function control(req: IncomingMessage, res: ServerResponse, sub: string, url: URL): Promise<void> {
    const method = req.method ?? "GET";
    // Everything but the public description needs the control token: header, or ?token= for an EventSource or a link.
    if (!(method === "GET" && sub === "/info")) {
      const given = typeof req.headers["x-fd-control-token"] === "string" ? req.headers["x-fd-control-token"] : (url.searchParams.get("token") ?? "");
      if (!tokenMatches(given, controlToken)) return json(res, 401, { error: "the control API needs the workbench's control token (X-FD-Control-Token header, or ?token=)" });
    }
    const bodyOf = async () => JSON.parse((await readBody(req, 16 << 20)).toString("utf8") || "{}") as JsonObject;
    if (await certificationRoute(certCtx, method, `/control${sub}`, url, true, bodyOf, (status, b) => json(res, status, b))) return;
    if (await sessionRoute(sessionCtx, method, sub, url, bodyOf, (status, b) => json(res, status, b))) return;
    if (flows && sub.startsWith("/workbench/")) {
      const wsub = sub.slice("/workbench".length);
      const reply = (status: number, b: unknown) => json(res, status, b);
      // The report service's part first (POST /report), then the mock service's flow calls (or 404).
      if (await reportRoute(method, wsub, url, bodyOf, reply, (sessionId, body, userId) => generateReport({ flows, routes: routes.routes, validator, rules: validationRules, ...(workbenchDb ? { db: workbenchDb } : {}) }, sessionId, body, userId))) return;
      await workbenchRoute(flows, method, wsub, url, bodyOf, reply);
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
      if (method === "GET") return json(res, 200, participantRegistry.list());
      if (method === "POST") {
        const r = participantRegistry.registerFromBody(await bodyOf());
        return json(res, r.status, r.body);
      }
    }
    const del = /^\/participants\/([^/]+)$/.exec(sub);
    if (del && method === "DELETE") {
      const id = decodeURIComponent(del[1]!);
      if (participantRegistry.isReserved(id)) return json(res, 400, { error: `${id} is the workbench's own subscriber id` });
      participantRegistry.remove(id);
      return json(res, 200, { removed: id });
    }
    // The developer tools' endpoints, when the workbench was started with fd-lab.
    if (self) {
      const call: ControlCall = { req, res, method, sub, url, body: bodyOf, reply: (status, b) => json(res, status, b) };
      for (const x of extensions) if (x.control && (await x.control(call, self))) return;
    }
    json(res, 404, { error: `no control endpoint ${method} ${sub}` });
  }

  self = {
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
    templates,
    ...(tls ? { certPath: tls.certPath } : {}),
    controlToken,
    register: (p: Participant) => participantRegistry.register(p),
    parts,
    ...(flows && recorder && memory ? { flows, recorder, memory } : {}),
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
  return self;
}
