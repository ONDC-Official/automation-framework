/**
 * What every role's code shares: the loaded configuration, findings, the context and envelope
 * builders, FD errors, and the ledger helpers.
 */
import { randomUUID } from "node:crypto";
import { loadCatalogue, type ErrorCatalogue } from "../catalogue.js";
import type { SignedBytes } from "../digest.js";
import { defaultFixtures, type FdFixtures } from "../fixtures/index.js";
import { isRecord, type JsonObject } from "../json.js";
import { deriveRouteTable, FD_DOMAIN, loadRouteTable, type FdRoute, type RouteIndex } from "../routes.js";
import { weekdayCalendar, type BusinessCalendar } from "../sla.js";
import { parseSpec, releaseOf, type SpecDocument } from "../spec.js";
import type { Finding } from "../state.js";
import { JOURNEY_RULES, type JourneyRule } from "./rules.js";
import type { Endpoint, EngineRole, FdState, MessageRecord, VerdictError } from "./state.js";
import { istTimestamp } from "./time.js";
import type { EngineConfig, FdIdentity, Json } from "./types.js";

export class EngineError extends Error {
  override name = "EngineError";
}

/**
 * Workbench error codes (M2-DESIGN D-5) the engine uses where the catalogue registers none:
 * class `PROTOCOL`, reason `FIELD_CONSTRAINT_VIOLATED`, a `fieldPath`, never retryable.
 * `FD-PWB-0005` is fd-gate's; `FD-PWB-0040` is the engine's own.
 */
export const WORKBENCH_CODES = {
  /** The object a request names is not held, or is held for another investor app (fd-gate uses it for GETs too). */
  OBJECT_UNKNOWN: "FD-PWB-0005",
  /** A journey rule with no registered code: out of sequence, a missing consent, an unpriced bucket… */
  JOURNEY_REFUSED: "FD-PWB-0040",
  /** REJECTED after an eligibility BLOCKED: the spec registers no code for the block reasons. */
  ELIGIBILITY_BLOCKED: "FD-PWB-0041",
  /** No GRANTED consent for the request (x-fd-precondition): the spec registers no CONSENT code. */
  CONSENT_REFUSED: "FD-PWB-0042",
  /** A value outside the issuer's declared fieldConstraints: the spec registers no code for it. */
  FIELD_LIMIT: "FD-PWB-0043",
  /** A withdrawal inside the minimum holding period: the spec registers no WITHIN_LOCK_IN code. */
  WITHIN_LOCK_IN: "FD-PWB-0044",
} as const;

/** Workbench codes that are not the default PROTOCOL / FIELD_CONSTRAINT_VIOLATED shape. */
const WORKBENCH_CODE_SHAPES: Record<string, { class: string; reason: string }> = {
  "FD-PWB-0042": { class: "CONSENT", reason: "CONSENT_ABSENT_OR_EXPIRED" },
  "FD-PWB-0044": { class: "SERVICING", reason: "WITHIN_LOCK_IN" },
  // FD-PWB-0043 (a declared field constraint) keeps the default shape: PROTOCOL, FIELD_CONSTRAINT_VIOLATED.
};

const WORKBENCH_CODE_NAMES: Record<string, string> = {
  [WORKBENCH_CODES.OBJECT_UNKNOWN]: "OBJECT_UNKNOWN",
  [WORKBENCH_CODES.JOURNEY_REFUSED]: "JOURNEY_REFUSED",
  [WORKBENCH_CODES.ELIGIBILITY_BLOCKED]: "ELIGIBILITY_BLOCKED",
  [WORKBENCH_CODES.CONSENT_REFUSED]: "CONSENT_REFUSED",
  [WORKBENCH_CODES.FIELD_LIMIT]: "FIELD_LIMIT",
  [WORKBENCH_CODES.WITHIN_LOCK_IN]: "WITHIN_LOCK_IN",
};

export interface Kit {
  role: EngineRole;
  identity: FdIdentity;
  self: Endpoint;
  spec: SpecDocument;
  routes: RouteIndex;
  catalogue: ErrorCatalogue;
  fixtures: FdFixtures;
  /** `context.version`: the route table's release. */
  version: string;
  /** `fdEnvelope.payloadVersion`: the spec's `x-fd-payload-version`. */
  payloadVersion: string;
  ttl: string;
  signedBytes: SignedBytes;
  defaultCounterparty: Endpoint | null;
  keyLookup: EngineConfig["keyLookup"];
  calendar: BusinessCalendar;
  now(): Date;
  timestamp(): string;
  uuid(): string;
  /** A minted identifier: `<prefix>-<12 upper-case hex>`. */
  mint(prefix: string): string;
}

function loadRoutes(spec: SpecDocument, routes: unknown): RouteIndex {
  if (routes === undefined || routes === null) return loadRouteTable(deriveRouteTable(spec));
  if (isRecord(routes) && typeof routes.match === "function" && isRecord(routes.table)) return routes as unknown as RouteIndex;
  return loadRouteTable(routes);
}

/** Re-homes the fixtures' home issuer to the workbench's identity, so the issuer quotes as itself. */
function rehome(fixtures: FdFixtures, role: EngineRole, subscriberId: string): FdFixtures {
  if (role !== "DEPOSIT_ISSUER" || fixtures.homeIssuer === subscriberId) return fixtures;
  const home = fixtures.homeIssuer;
  const swap = <T extends JsonObject>(o: T): T => (o.issuerSubscriberId === home ? { ...o, issuerSubscriberId: subscriberId } : o);
  return {
    ...fixtures,
    homeIssuer: subscriberId,
    schemes: fixtures.schemes.map(swap),
    rateCards: fixtures.rateCards.map(swap),
  };
}

export function makeKit(cfg: EngineConfig): Kit {
  const spec = parseSpec(cfg.spec);
  const routes = loadRoutes(spec, cfg.routes);
  const release = releaseOf(spec);
  if (routes.table.version !== release) throw new EngineError(`the route table is for release ${routes.table.version}, but the spec is ${release}`);
  if (routes.table.domain !== FD_DOMAIN) throw new EngineError(`the route table is for domain ${routes.table.domain}, not ${FD_DOMAIN}`);
  const identity = cfg.identity;
  if (!identity || typeof identity.subscriberId !== "string" || typeof identity.subscriberUri !== "string") {
    throw new EngineError("identity needs subscriberId and subscriberUri");
  }
  if (!["DEPOSIT_ISSUER", "INVESTOR_APP", "NETWORK_ADMIN"].includes(cfg.role)) throw new EngineError(`role ${String(cfg.role)} is not DEPOSIT_ISSUER, INVESTOR_APP or NETWORK_ADMIN`);
  if (cfg.role === "DEPOSIT_ISSUER" && (!identity.signingPrivateKey || !identity.uniqueKeyId)) {
    throw new EngineError("as DEPOSIT_ISSUER the workbench signs quotes: identity needs signingPrivateKey and uniqueKeyId");
  }
  const info = isRecord(spec.info) ? spec.info : {};
  const clock = cfg.clock ?? (() => new Date());
  const uuid = cfg.uuid ?? (() => randomUUID());
  return {
    role: cfg.role,
    identity,
    self: { subscriberId: identity.subscriberId, subscriberUri: identity.subscriberUri },
    spec,
    routes,
    catalogue: loadCatalogue(spec),
    fixtures: rehome(cfg.fixtures ?? defaultFixtures(), cfg.role, identity.subscriberId),
    version: routes.table.version,
    payloadVersion: typeof info["x-fd-payload-version"] === "string" ? info["x-fd-payload-version"] : "1.0",
    ttl: cfg.ttl ?? "PT30S",
    signedBytes: cfg.quoteSignedBytes ?? "digest",
    defaultCounterparty: cfg.counterparty ?? null,
    keyLookup: cfg.keyLookup,
    calendar: cfg.businessCalendar ?? weekdayCalendar(),
    now: () => clock(),
    timestamp: () => istTimestamp(clock()),
    uuid,
    mint: (prefix) => `${prefix}-${uuid().replace(/-/g, "").slice(-12).toUpperCase()}`,
  };
}

// ── findings ──────────────────────────────────────────────────────────────────

/** A route's requirement IDs; a callback that declares none inherits its request's. */
export function routeRequirements(kit: Kit, route: FdRoute | undefined): string[] {
  if (!route) return [];
  if (route.requirements.length === 0 && route.inReplyTo) return [...(kit.routes.find(route.inReplyTo)?.requirements ?? [])];
  return [...route.requirements];
}

export interface FindingExtra {
  messageId?: string | null;
  fieldPath?: string;
  errorCode?: string;
  reference?: string;
}

export function makeFinding(kit: Kit, rule: JourneyRule, route: FdRoute | undefined, detail: string, extra: FindingExtra = {}): Finding {
  const ids = [...new Set([...routeRequirements(kit, route), ...JOURNEY_RULES[rule].requirements])];
  const finding: Finding = { requirementIds: ids, rule, detail };
  if (route) finding.action = route.action;
  if (extra.messageId) finding.messageId = extra.messageId;
  if (extra.errorCode !== undefined) finding.errorCode = extra.errorCode;
  if (extra.fieldPath !== undefined) finding.fieldPath = extra.fieldPath;
  if (extra.reference !== undefined) finding.reference = extra.reference;
  return finding;
}

// ── context, envelope, errors ────────────────────────────────────────────────

export interface ContextEnds {
  bap: Endpoint;
  /** Null only for a `discovery_schemes_query` broadcast. */
  bpp: Endpoint | null;
}

/** A fresh context: new `message_id`, the clock's `timestamp`, the transaction's endpoints. */
export function newContext(kit: Kit, action: string, ends: ContextEnds, transactionId: string, ttl?: string): Json {
  const context: Json = {
    domain: FD_DOMAIN,
    location: { country: { code: "IND" }, city: { code: "*" } },
    version: kit.version,
    action,
    bap_id: ends.bap.subscriberId,
    bap_uri: ends.bap.subscriberUri,
  };
  if (ends.bpp) {
    context.bpp_id = ends.bpp.subscriberId;
    context.bpp_uri = ends.bpp.subscriberUri;
  }
  context.transaction_id = transactionId;
  context.message_id = kit.uuid();
  context.timestamp = kit.timestamp();
  context.ttl = ttl ?? kit.ttl;
  return context;
}

/**
 * A SYNC answer's context: the request's, echoed, with this answer's `timestamp`. The answer to
 * a POST echoes the request's `message_id` (Context.message_id); a GET carried none, so its
 * answer gets a fresh one (`freshMessageId`).
 */
export function echoContext(kit: Kit, context: Json, freshMessageId = false): Json {
  const out = { ...structuredClone(context), timestamp: kit.timestamp() };
  if (freshMessageId) out.message_id = kit.uuid();
  return out;
}

/** The `fdEnvelope` of a message on `route`. A SYNC answer (`response`) is sent by the callee. */
export function newEnvelope(kit: Kit, route: FdRoute, leg: "request" | "response", correlation: Json, inReplyTo?: string): Json {
  const role = leg === "response" ? (route.callee === "INDEX" ? "NETWORK_ADMIN" : route.callee) : route.action.startsWith("on_") ? "DEPOSIT_ISSUER" : "INVESTOR_APP";
  const envelope: Json = { envelopeVersion: "1.0", payloadVersion: kit.payloadVersion, mode: route.mode, originatorRole: role };
  if (inReplyTo !== undefined) envelope.inReplyTo = inReplyTo;
  envelope.correlation = correlation;
  return envelope;
}

/**
 * An FD `Error` for a refusal: a registered code through the catalogue (`makeError`), or a
 * workbench code (`FD-PWB-*`) shaped by D-5.
 */
export function fdError(kit: Kit, refusal: VerdictError, obligedParty = "N-01 INVESTOR_APP"): Json {
  if (kit.catalogue.has(refusal.code)) {
    const opts: Parameters<ErrorCatalogue["makeError"]>[1] = { obligedParty, message: refusal.message };
    if (refusal.fieldPath !== undefined) opts.fieldPath = refusal.fieldPath;
    if (refusal.reference !== undefined) opts.reference = refusal.reference;
    if (refusal.remedy !== undefined) opts.remedy = refusal.remedy;
    return kit.catalogue.makeError(refusal.code, opts);
  }
  if (!/^FD-PWB-\d{4}$/.test(refusal.code)) throw new EngineError(`${refusal.code} is neither a registered code nor a workbench FD-PWB code`);
  const error: Json = {
    code: refusal.code,
    // A workbench code standing in for an unregistered CONSENT or SERVICING reason keeps that class
    // and reason, so an expectation by reason or class still matches it.
    class: WORKBENCH_CODE_SHAPES[refusal.code]?.class ?? "PROTOCOL",
    reason: WORKBENCH_CODE_SHAPES[refusal.code]?.reason ?? "FIELD_CONSTRAINT_VIOLATED",
    message: `${WORKBENCH_CODE_NAMES[refusal.code] ?? "WORKBENCH"}: ${refusal.message}`,
    obligedParty,
    retryable: false,
    fieldPath: refusal.fieldPath ?? "/context/action",
  };
  if (refusal.reference !== undefined) error.reference = refusal.reference;
  if (refusal.remedy !== undefined) error.remedy = refusal.remedy;
  return error;
}

/** A NACK in ONDC's shape: the received context echoed, no `fdEnvelope`, the error. */
export function nackBody(context: Json, error: Json): Json {
  return { context: structuredClone(context), message: { ack: { status: "NACK" } }, error };
}

/** An ACK in ONDC's shape, echoing the received context. */
export function ackBody(context: Json): Json {
  return { context: structuredClone(context), message: { ack: { status: "ACK" } } };
}

// ── ledger ─────────────────────────────────────────────────────────────────────

export function withMessage(state: FdState, record: Omit<MessageRecord, "seq">): [FdState, MessageRecord] {
  const full = { ...record, seq: state.engine.messages.length } as MessageRecord;
  return [{ ...state, engine: { ...state.engine, messages: [...state.engine.messages, full] } }, full];
}

export function withFindings(state: FdState, findings: Finding[]): FdState {
  if (findings.length === 0) return state;
  return { ...state, engine: { ...state.engine, findings: [...state.engine.findings, ...findings] } };
}

export function patchLedger(state: FdState, patch: Partial<FdState["engine"]>): FdState {
  return { ...state, engine: { ...state.engine, ...patch } };
}

/** The last message the workbench sent for an action (optionally with a given message id). */
export function lastSent(state: FdState, action: string, messageId?: string): MessageRecord | undefined {
  for (let i = state.engine.messages.length - 1; i >= 0; i--) {
    const m = state.engine.messages[i] as MessageRecord;
    if (m.direction === "out" && m.action === action && (messageId === undefined || m.messageId === messageId)) return m;
  }
  return undefined;
}

/** The first message (original, not a replay) matching a predicate. */
export function findMessage(state: FdState, predicate: (m: MessageRecord) => boolean): MessageRecord | undefined {
  return state.engine.messages.find((m) => m.replayOf === undefined && predicate(m));
}

export function contextOf(body: Json): Json {
  return isRecord(body) && isRecord(body.context) ? body.context : {};
}

export function correlationOf(body: Json): Json {
  return isRecord(body) && isRecord(body.fdEnvelope) && isRecord(body.fdEnvelope.correlation) ? body.fdEnvelope.correlation : {};
}

export function messageOf(body: Json): Json {
  return isRecord(body) && isRecord(body.message) ? body.message : {};
}

/** The transaction id to draft under: the state's, or a minted one recorded in the returned state. */
export function transactionIdFor(kit: Kit, state: FdState): [FdState, string] {
  if (state.transactionId) return [state, state.transactionId];
  const id = kit.uuid();
  return [{ ...state, transactionId: id }, id];
}

/**
 * Whether an error is the refusal an expectation asks for. The expectation is `|`-separated
 * alternatives, each an error code (`FD-PRODUCT-0007`), a RejectionReason, an ErrorClass, or `ANY`
 * for any typed error.
 */
export function refusalMatches(expectation: string, error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as Record<string, unknown>;
  return expectation
    .split("|")
    .map((t) => t.trim())
    .some((t) => t === "ANY" || t === e.code || t === e.reason || t === e.class);
}

/** `scenario.expectRefusal` as the one string an expectation is stored as, or undefined. */
export function refusalExpectation(v: unknown): string | undefined {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (Array.isArray(v)) {
    const parts = v.filter((x): x is string => typeof x === "string" && x.trim() !== "");
    return parts.length ? parts.join("|") : undefined;
  }
  return undefined;
}
