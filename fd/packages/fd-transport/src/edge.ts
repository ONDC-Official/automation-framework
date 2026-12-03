import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ErrorCode, ErrorCodes } from "@ondc-fd/fd-errors";
import type { Role, Route, RouteTable } from "@ondc-fd/fd-routes";
import { buildPath, RouteMatcher } from "@ondc-fd/fd-routes";
import type { ErrorObject, FdValidator } from "@ondc-fd/fd-schemas";
import { authorizationHeader, bodyDigest, istTimestamp, messageValidity, verifyAuthorization } from "@ondc-fd/fd-signing";
import type { Evidence, Exchange } from "./evidence.ts";
import { BodyTooLargeError, readBody, request } from "./http.ts";
import type { Registry } from "./registry.ts";
import type { Finding, Identity, InboundHandler, InboundOutcome, InboundPolicy, JsonObject, OutboundPlan, RegistryRecord } from "./types.ts";
import { DOMAIN, MAX_BODY_BYTES, ROLE_SEGMENTS } from "./types.ts";

export interface EdgeOptions {
  routes: RouteTable;
  validator: FdValidator;
  codes: ErrorCodes;
  registry: Registry;
  identities: Partial<Record<Role, Identity>>;
  handler: InboundHandler;
  evidence: Evidence;
  /** Accept self-signed certificates on outbound calls (local counterparties). */
  insecureOutboundTls?: boolean;
  /** Tolerated clock skew on a message's start, seconds. */
  skewSeconds?: number;
  /** `ttl` the workbench puts on the messages it sends. */
  ttl?: string;
  /** A deployment's own checks on inbound messages (the workbench's session settings). */
  policy?: InboundPolicy;
  now?: () => Date;
}

const LOCATION = { country: { code: "IND" }, city: { code: "*" } };
const NOISE = new Set(["oneOf", "anyOf", "allOf", "if", "not"]);
const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
const obliged = (role: Role) => (role === "DEPOSIT_ISSUER" ? "N-02 DEPOSIT_ISSUER" : role === "INVESTOR_APP" ? "N-01 INVESTOR_APP" : "INDEX");

/**
 * Whether a URI a message names lies within a registered subscriber_url: the same URI, or one
 * under it at a path boundary — `https://a.in/fd` admits `https://a.in/fd/v0.1`, not `https://a.in/fdx`.
 */
export function uriWithin(claimed: string, registered: string): boolean {
  const base = registered.replace(/\/+$/, "");
  const uri = claimed.replace(/\/+$/, "");
  return uri === base || uri.startsWith(`${base}/`);
}

/** The most specific schema error, as a JSON Pointer into the payload, and its message. */
export function firstSchemaError(errors: ErrorObject[]): { fieldPath: string; message: string } {
  const leaf = errors.filter((e) => !NOISE.has(e.keyword));
  const e = (leaf.length > 0 ? leaf : errors)[0];
  if (!e) return { fieldPath: "", message: "invalid" };
  const missing = e.keyword === "required" ? `/${String((e.params as { missingProperty?: string }).missingProperty)}` : "";
  return { fieldPath: `${e.instancePath}${missing}`, message: `${e.instancePath || "/"}${missing ? missing : ""} ${e.message ?? e.keyword}` };
}

export interface Stored {
  digest: string;
  status: number;
  body: string;
  seq: number;
  /**
   * When the message stops being valid (timestamp + ttl + skew). After that any copy of it is
   * refused as MESSAGE_EXPIRED, which is checked before the replay store, so the record can go.
   */
  validUntilMs: number;
}

/** Sweep the replay store at most this often. */
const SWEEP_EVERY_MS = 60_000;

class Rejection extends Error {
  readonly code: ErrorCode;
  readonly fieldPath: string | undefined;
  constructor(code: ErrorCode, message: string, fieldPath?: string) {
    super(message);
    this.code = code;
    this.fieldPath = fieldPath;
  }
}

/**
 * The FD edge: serves every FD action at its spec path under `/fd/v0.1/<role>`, for each role
 * it holds an identity for, and sends the workbench's own messages. Inbound, in order:
 *
 *   route → size (8 MiB) → signature (Registry) → JSON → schema → context (action, version,
 *   ttl, recipient, sender) → idempotency (sender, recipient, action, message_id) → handler
 *
 * Every rejection is a `NACK` with HTTP 200 and a catalogued code, as an FD rejection travels.
 */
export class FdTransport {
  readonly release: string;
  readonly routes: RouteTable;
  private readonly matcher: RouteMatcher;
  private readonly opts: EdgeOptions;
  private readonly seen = new Map<string, Stored>();
  private lastSweep = 0;
  /** Messages being processed, so a concurrent duplicate waits for and replays the first answer. */
  private readonly pending = new Map<string, { digest: string; done: Promise<Stored | undefined> }>();
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(opts: EdgeOptions) {
    this.opts = opts;
    this.routes = opts.routes;
    this.matcher = new RouteMatcher(opts.routes.routes);
    this.release = opts.routes.spec.version.replace(/-.*$/, "");
  }

  private now(): Date {
    return this.opts.now ? this.opts.now() : new Date();
  }

  route(action: string): Route {
    const r = this.matcher.byAction(action);
    if (!r) throw new Error(`no route for ${action}`);
    return r;
  }

  identity(role: Role): Identity {
    const id = this.opts.identities[role];
    if (!id) throw new Error(`the workbench holds no ${role} identity`);
    return id;
  }

  /** Messages held for replay: those still inside their validity window. */
  /** The replay store (answers to messages still inside their validity window), kept across a restart. */
  replaySnapshot(): [string, Stored][] {
    this.sweep(true);
    return [...this.seen].map(([k, v]) => [k, { ...v }]);
  }

  /** Restores what `replaySnapshot()` wrote; records already expired are dropped. */
  restoreReplays(entries: [string, Stored][]): void {
    const now = Date.now();
    for (const [k, v] of entries) if (v && typeof v.validUntilMs === "number" && v.validUntilMs > now) this.seen.set(k, { ...v });
  }

  replayStoreSize(): number {
    this.sweep(true);
    return this.seen.size;
  }

  /**
   * Drops replay records whose message can no longer be accepted. Exact, not a fixed retention:
   * a copy after timestamp + ttl is refused as MESSAGE_EXPIRED before the store is consulted.
   */
  private sweep(force = false): void {
    const now = this.now().getTime();
    if (!force && now - this.lastSweep < SWEEP_EVERY_MS) return;
    this.lastSweep = now;
    for (const [k, v] of this.seen) if (v.validUntilMs < now) this.seen.delete(k);
  }

  /** Cancels any callbacks still scheduled. */
  close(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  // ── inbound ────────────────────────────────────────────────────────────────────────────

  /**
   * @param subPath the request path after `/fd/v0.1`, e.g. `/issuer/quotes` — raw, without query.
   */
  async handle(req: IncomingMessage, res: ServerResponse, subPath: string, fullUrl: string): Promise<void> {
    const started = Date.now();
    const method = (req.method ?? "GET").toUpperCase();
    const [segment = "", ...rest] = subPath.replace(/^\//, "").split("/");
    const role = ROLE_SEGMENTS[segment];
    const identity = role ? this.opts.identities[role] : undefined;
    const path = "/" + rest.join("/").replace(/\?.*$/, "");
    const findings: Finding[] = [];
    const authorization = typeof req.headers["authorization"] === "string" ? req.headers["authorization"] : undefined;
    // Who the message says it is from, until its signature verifies.
    let counterparty = /keyId="([^"|]+)\|/.exec(authorization ?? "")?.[1];
    let counterpartyVerified = false;

    const finish = (status: number, body: string, extra: Partial<Exchange> = {}, raw = "") => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(body);
      this.opts.evidence.record({
        direction: "in",
        role: role ?? segment,
        ...(counterparty ? { counterparty, counterpartyVerified } : {}),
        action: extra.action ?? null,
        method,
        url: fullUrl,
        ...(authorization ? { authorization } : {}),
        requestBody: raw,
        status,
        responseBody: body,
        durationMs: Date.now() - started,
        findings,
        ...extra,
      });
    };

    if (!role || !identity) {
      finish(404, JSON.stringify({ error: `the workbench plays no role at /fd/v0.1/${segment}` }));
      return;
    }
    const match = this.matcher.match(method, path, role);
    if (!match) {
      finish(404, JSON.stringify({ error: `no FD action is served at ${method} ${path} for ${role}` }));
      return;
    }
    const { route, params } = match;

    let raw: Buffer;
    try {
      raw = await readBody(req, MAX_BODY_BYTES);
    } catch (e) {
      if (e instanceof BodyTooLargeError) {
        const code = this.opts.codes.transport("MESSAGE_TOO_LARGE");
        findings.push({ severity: "error", code: code.code, message: e.message });
        finish(200, JSON.stringify(this.nack({}, code, e.message, route.sender)), { action: route.action });
        return;
      }
      throw e;
    }
    const text = raw.toString("utf8");
    let parsed: unknown;
    let parseError: string | undefined;
    if (method !== "GET") {
      try {
        parsed = JSON.parse(text);
      } catch (e) {
        parseError = (e as Error).message;
      }
    }
    const body = isObj(parsed) ? parsed : null;
    const ctx = body && isObj(body["context"]) ? (body["context"] as JsonObject) : undefined;

    let signerRecord: RegistryRecord | undefined;
    // The idempotency reservation for this message, settled on every path out of here.
    let reserved: string | undefined;
    let validUntilMs = 0;
    let settle: (s: Stored | undefined) => void = () => undefined;
    try {
      // Signature, over the raw bytes as received. A session may turn the check off (header validation).
      const checkSignature = this.opts.policy?.checkSignature ? await this.opts.policy.checkSignature({ receiver: identity, claimed: counterparty, context: ctx }) : true;
      const verdict = await verifyAuthorization({
        header: authorization,
        body: raw,
        skewSeconds: this.opts.skewSeconds ?? 30,
        now: Math.floor(this.now().getTime() / 1000),
        publicKeyFor: async (sub, uk) => {
          signerRecord = await this.opts.registry.lookup(sub, uk);
          return signerRecord?.signing_public_key;
        },
      });
      let signer: { subscriberId: string; uniqueKeyId: string; record: RegistryRecord };
      if (verdict.ok) {
        signer = { subscriberId: verdict.parts.subscriberId, uniqueKeyId: verdict.parts.uniqueKeyId, record: signerRecord! };
        counterpartyVerified = true;
      } else if (!checkSignature) {
        // Not checked: the sender is who the keyId, or else the context, says it is.
        const isOnMsg = route.action.startsWith("on_");
        const claimedId = counterparty ?? (ctx ? String(ctx[isOnMsg ? "bpp_id" : "bap_id"] ?? "") : "");
        if (!claimedId) throw new Rejection(this.opts.codes.transport("SIGNATURE_INVALID"), `${verdict.failure}: ${verdict.detail}; and no sender is named`);
        const known = await this.opts.registry.lookup(claimedId).catch(() => undefined);
        signer = { subscriberId: claimedId, uniqueKeyId: known?.ukId ?? "", record: known ?? { subscriber_id: claimedId, ukId: "", signing_public_key: "" } };
        findings.push({ severity: "info", code: "SIGNATURE_NOT_CHECKED", message: `header validation is off for this session; the signature was not checked (${verdict.failure})` });
      } else {
        const code = verdict.failure === "UNKNOWN_KEY" ? this.opts.codes.transport("SUBSCRIBER_NOT_REGISTERED") : this.opts.codes.transport("SIGNATURE_INVALID");
        throw new Rejection(code, `${verdict.failure}: ${verdict.detail}`);
      }
      counterparty = signer.subscriberId;

      let replyContext: JsonObject;
      let storeKey: string | undefined;
      const digest = bodyDigest(raw);
      if (method === "GET") {
        if (raw.length > 0) findings.push({ severity: "warning", code: "GET_WITH_BODY", message: "a GET read carries no body; the body was ignored" });
        replyContext = this.getContext(route, identity, signer.record);
      } else {
        if (parseError !== undefined || !body) {
          throw new Rejection(this.opts.codes.transport("BODY_NOT_JSON"), parseError ?? "the body is not a JSON object");
        }
        const check = this.opts.validator.validateAt(route.requestSchema!, body);
        if (!check.valid) {
          const first = firstSchemaError(check.errors);
          throw new Rejection(this.opts.codes.transport("SCHEMA_VIOLATION"), first.message, first.fieldPath);
        }
        const c = ctx!;
        if (c["action"] !== route.action) {
          throw new Rejection(this.opts.codes.transport("ACTION_PATH_MISMATCH"), `context.action is ${String(c["action"])}, but ${method} ${path} is ${route.action}`, "/context/action");
        }
        if (c["version"] !== this.release) {
          throw new Rejection(this.opts.codes.transport("VERSION_UNSUPPORTED"), `context.version is ${String(c["version"])}; this workbench implements ${this.release}`, "/context/version");
        }
        const validity = messageValidity(String(c["timestamp"]), String(c["ttl"]), this.now(), (this.opts.skewSeconds ?? 30) * 1000);
        if (!validity.ok) throw new Rejection(this.opts.codes.transport("MESSAGE_EXPIRED"), validity.detail, "/context/timestamp");
        validUntilMs = validity.expiresAt.getTime() + (this.opts.skewSeconds ?? 30) * 1000;
        const isOn = route.action.startsWith("on_");
        const recipientKey = isOn ? "bap_id" : "bpp_id";
        const broadcastAtIndex = route.action === "discovery_schemes_query" && identity.role === "INDEX" && c["bpp_id"] === undefined && c["bpp_uri"] === undefined;
        if (broadcastAtIndex) {
          // The broadcast form asks the gateway to fan out; with no gateway in the path it reaches the index directly.
          findings.push({ severity: "info", code: "BROADCAST_AT_INDEX", message: "a broadcast discovery query (no bpp_id/bpp_uri) reached the index directly; answered as the index" });
        } else if (c[recipientKey] !== identity.subscriberId) {
          throw new Rejection(this.opts.codes.transport("RECIPIENT_MISMATCH"), `${recipientKey} is ${String(c[recipientKey])}; this endpoint is ${identity.subscriberId}`, `/context/${recipientKey}`);
        }
        const senderKey = isOn ? "bpp_id" : "bap_id";
        if (c[senderKey] !== signer.subscriberId) {
          throw new Rejection(this.opts.codes.transport("SENDER_MISMATCH"), `${senderKey} is ${String(c[senderKey])}, but the message is signed by ${signer.subscriberId}`, `/context/${senderKey}`);
        }
        const senderUriKey = isOn ? "bpp_uri" : "bap_uri";
        const registered = signer.record.subscriber_url?.replace(/\/+$/, "");
        if (registered && !uriWithin(String(c[senderUriKey]), registered)) {
          throw new Rejection(
            this.opts.codes.transport("SENDER_MISMATCH"),
            `${senderUriKey} ${String(c[senderUriKey])} does not agree with ${signer.subscriberId}'s registered subscriber_url ${registered}`,
            `/context/${senderUriKey}`,
          );
        }
        replyContext = c;
        storeKey = `${signer.subscriberId}|${identity.subscriberId}|${route.action}|${String(c["message_id"])}`;
        const inFlight = this.pending.get(storeKey);
        const prior = this.seen.get(storeKey) ?? (inFlight && inFlight.digest === digest ? await inFlight.done : undefined);
        if (prior) {
          if (prior.digest === digest) {
            findings.push({ severity: "info", code: "REPLAY", message: `repeated message_id; the original response (exchange #${prior.seq}) is replayed` });
            finish(prior.status, prior.body, { action: route.action, replayOf: prior.seq, ...this.ids(c) }, text);
            return;
          }
          throw new Rejection(this.opts.codes.transport("MESSAGE_ID_REUSED"), `message_id ${String(c["message_id"])} was used with a different body (exchange #${prior.seq})`, "/context/message_id");
        }
        if (inFlight && inFlight.digest !== digest) {
          throw new Rejection(this.opts.codes.transport("MESSAGE_ID_REUSED"), `message_id ${String(c["message_id"])} is being processed with a different body`, "/context/message_id");
        }
        // The deployment's own checks (session settings: protocol rules, time, history).
        const refused = this.opts.policy?.check ? await this.opts.policy.check({ receiver: identity, route, body: body!, context: c, signerId: signer.subscriberId }) : undefined;
        if (refused) throw new Rejection(this.opts.codes.transport(refused.transport), refused.message, refused.fieldPath);
      }
      if (storeKey) {
        const done = new Promise<Stored | undefined>((r) => (settle = r));
        this.pending.set(storeKey, { digest, done });
        reserved = storeKey;
      }

      let outcome: InboundOutcome;
      try {
        const query = Object.fromEntries(new URL(fullUrl, "https://localhost").searchParams);
        outcome = await this.opts.handler.handle({ receiver: identity, route, params, query, body, signer });
      } catch (e) {
        findings.push({ severity: "error", code: "WORKBENCH_DEFECT", message: `the simulator failed: ${(e as Error).message}` });
        throw new Rejection(this.opts.codes.transport("INTERNAL_ERROR"), "the workbench could not produce an answer");
      }

      if (outcome.kind === "nack") {
        const code = this.opts.codes.get(outcome.code);
        if (!code) {
          findings.push({ severity: "error", code: "WORKBENCH_DEFECT", message: `the simulator named an uncatalogued code ${outcome.code}` });
          throw new Rejection(this.opts.codes.transport("INTERNAL_ERROR"), "the workbench could not produce an answer");
        }
        throw new Rejection(code, outcome.message, outcome.fieldPath);
      }
      let status: number;
      let out: JsonObject;
      if (outcome.kind === "sync") {
        out = outcome.body;
        out["context"] = method === "GET" ? replyContext : { ...replyContext, timestamp: istTimestamp(this.now()) };
        const env = isObj(out["fdEnvelope"]) ? (out["fdEnvelope"] as JsonObject) : (out["fdEnvelope"] = {});
        if (method === "GET") delete env["inReplyTo"];
        else env["inReplyTo"] = replyContext["message_id"] as string;
        const check = this.opts.validator.validateAt(route.responseSchema!, out);
        if (!check.valid) {
          const first = firstSchemaError(check.errors);
          findings.push({ severity: "error", code: "WORKBENCH_DEFECT", message: `the workbench's own answer is invalid: ${first.message}`, fieldPath: first.fieldPath });
          throw new Rejection(this.opts.codes.transport("INTERNAL_ERROR"), "the workbench produced an invalid answer");
        }
        status = 200;
      } else {
        out = { context: replyContext, message: { ack: { status: "ACK" } } };
        status = outcome.kind === "async" ? 202 : 200;
        for (const plan of outcome.followUps ?? []) this.schedule(identity.role, plan);
      }
      const outText = JSON.stringify(out);
      const ex = this.ids(method === "GET" ? replyContext : ctx);
      finish(status, outText, { action: route.action, ...ex }, text);
      if (storeKey) {
        const stored = { digest, status, body: outText, seq: this.lastSeq(), validUntilMs };
        this.sweep();
        this.seen.set(storeKey, stored);
        this.pending.delete(storeKey);
        reserved = undefined;
        settle(stored);
      }
    } catch (e) {
      // A rejected message stores nothing, so a retry is checked afresh; a concurrent duplicate
      // waiting on this one is released and processed on its own.
      if (reserved) {
        this.pending.delete(reserved);
        settle(undefined);
      }
      if (!(e instanceof Rejection)) throw e;
      findings.push({ severity: "error", code: e.code.code, message: e.message, ...(e.fieldPath ? { fieldPath: e.fieldPath } : {}) });
      const echo = method === "GET" && signerRecord ? this.getContext(route, identity, signerRecord) : (ctx ?? {});
      const nack = this.nack(echo, e.code, e.message, route.sender, e.fieldPath);
      finish(200, JSON.stringify(nack), { action: route.action, ...this.ids(ctx) }, text);
    }
  }

  private lastSeq(): number {
    const all = this.opts.evidence.since(0);
    return all.length ? all[all.length - 1]!.seq : 0;
  }

  private ids(ctx: JsonObject | undefined): Partial<Exchange> {
    if (!ctx) return {};
    const out: Partial<Exchange> = {};
    if (typeof ctx["message_id"] === "string") out.messageId = ctx["message_id"];
    if (typeof ctx["transaction_id"] === "string") out.transactionId = ctx["transaction_id"];
    return out;
  }

  /** A GET read has no context; its response (or NACK) carries the one its request would have. */
  private getContext(route: Route, identity: Identity, signer: RegistryRecord): JsonObject {
    return {
      domain: DOMAIN,
      location: LOCATION,
      version: this.release,
      action: route.action,
      bap_id: signer.subscriber_id,
      bap_uri: signer.subscriber_url ?? "",
      bpp_id: identity.subscriberId,
      bpp_uri: identity.uri,
      transaction_id: randomUUID(),
      message_id: randomUUID(),
      timestamp: istTimestamp(this.now()),
      ttl: this.opts.ttl ?? "PT30S",
    };
  }

  /** A NACK in ONDC's shape with an FD Error. `obligedParty` is the sender, who must act. */
  nack(context: JsonObject, code: ErrorCode, message: string, sender: Role, fieldPath?: string): JsonObject {
    const error: JsonObject = {
      code: code.code,
      class: code.class,
      ...(code.reason ? { reason: code.reason } : {}),
      message,
      obligedParty: obliged(sender),
      retryable: code.retryable,
      ...(code.retryable ? { retryAfter: "PT30S" } : {}),
      ...(fieldPath !== undefined && fieldPath !== "" ? { fieldPath } : {}),
    };
    return { context, message: { ack: { status: "NACK" } }, error };
  }

  // ── outbound ───────────────────────────────────────────────────────────────────────────

  private schedule(role: Role, plan: OutboundPlan): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      void this.send(role, plan).catch(() => undefined);
    }, plan.delayMs ?? 300);
    this.timers.add(t);
  }

  /**
   * Sends one message as `fromRole`: builds its context, validates it against the action's
   * schema, signs it, sends it, and judges the answer against what the spec says comes back.
   */
  async send(fromRole: Role, plan: OutboundPlan): Promise<Exchange> {
    const started = Date.now();
    const identity = this.identity(fromRole);
    const route = this.route(plan.action);
    const findings: Finding[] = [];
    if (route.sender !== fromRole) throw new Error(`${route.action} is sent by ${route.sender}, not ${fromRole}`);
    const qs = plan.query && Object.keys(plan.query).length > 0 ? `?${new URLSearchParams(plan.query).toString()}` : "";
    const url = plan.toUri.replace(/\/+$/, "") + buildPath(route.path, plan.params ?? {}) + qs;

    let raw = "";
    let messageId: string | undefined;
    let transactionId: string | undefined;
    if (route.method === "POST") {
      const body = structuredClone(plan.body);
      const given = isObj(body["context"]) ? (body["context"] as JsonObject) : {};
      const ctx: JsonObject = { domain: DOMAIN, location: LOCATION, version: this.release, action: route.action };
      if (route.kind === "callback") {
        if (!plan.inReplyTo) throw new Error(`${route.action} is a callback; it needs the request it answers`);
        const req = plan.inReplyTo.context;
        for (const k of ["bap_id", "bap_uri", "bpp_id", "bpp_uri"]) if (req[k] !== undefined) ctx[k] = req[k];
        ctx["transaction_id"] = plan.inReplyTo.transactionId;
      } else if (fromRole === "DEPOSIT_ISSUER") {
        Object.assign(ctx, { bap_id: plan.toSubscriberId, bap_uri: plan.toUri, bpp_id: identity.subscriberId, bpp_uri: identity.uri });
        ctx["transaction_id"] = typeof given["transaction_id"] === "string" ? given["transaction_id"] : randomUUID();
      } else {
        Object.assign(ctx, { bap_id: identity.subscriberId, bap_uri: identity.uri, bpp_id: plan.toSubscriberId, bpp_uri: plan.toUri });
        ctx["transaction_id"] = typeof given["transaction_id"] === "string" ? given["transaction_id"] : randomUUID();
      }
      ctx["message_id"] = randomUUID();
      ctx["timestamp"] = istTimestamp(this.now());
      ctx["ttl"] = this.opts.ttl ?? "PT30S";
      body["context"] = ctx;
      const env = isObj(body["fdEnvelope"]) ? (body["fdEnvelope"] as JsonObject) : (body["fdEnvelope"] = {});
      if (route.kind === "callback") env["inReplyTo"] = plan.inReplyTo!.messageId;
      else delete env["inReplyTo"];
      plan.edit?.apply(body);
      plan.fault?.beforeSigning?.(body);
      const sentCtx = isObj(body["context"]) ? (body["context"] as JsonObject) : {};
      messageId = typeof sentCtx["message_id"] === "string" ? (sentCtx["message_id"] as string) : undefined;
      transactionId = typeof sentCtx["transaction_id"] === "string" ? (sentCtx["transaction_id"] as string) : undefined;
      const check = plan.fault?.beforeSigning ? { valid: true, errors: [] } : this.opts.validator.validateAt(route.requestSchema!, body);
      if (!check.valid) {
        const first = firstSchemaError(check.errors);
        findings.push({ severity: "error", code: "WORKBENCH_DEFECT", message: `not sent: the workbench's message is invalid: ${first.message}`, fieldPath: first.fieldPath });
        return this.opts.evidence.record({ direction: "out", role: fromRole, counterparty: plan.toSubscriberId, counterpartyVerified: true, action: route.action, method: route.method, url, requestBody: JSON.stringify(body), status: null, responseBody: "", durationMs: 0, messageId, transactionId, findings });
      }
      raw = JSON.stringify(body);
    }

    const authorization = authorizationHeader({ body: raw, privateKey: identity.privateKey, subscriberId: identity.subscriberId, uniqueKeyId: identity.uniqueKeyId });
    if (plan.fault?.afterSigning) raw = plan.fault.afterSigning(raw);
    let status: number | null = null;
    let responseBody = "";
    let error: string | undefined;
    try {
      const res = await request({
        method: route.method,
        url,
        headers: { "content-type": "application/json", authorization },
        ...(route.method === "POST" ? { body: raw } : {}),
        insecureTls: this.opts.insecureOutboundTls ?? false,
        timeoutMs: route.mode === "SYNC" ? 20_000 : 10_000,
      });
      status = res.status;
      responseBody = res.body;
      findings.push(...this.judgeAnswer(route, res.status, res.body, messageId));
    } catch (e) {
      error = (e as Error).message;
      findings.push({ severity: "error", code: "UNREACHABLE", message: `could not deliver: ${error}` });
    }
    return this.opts.evidence.record({
      direction: "out",
      role: fromRole,
      counterparty: plan.toSubscriberId,
      counterpartyVerified: true,
      action: route.action,
      method: route.method,
      url,
      authorization,
      requestBody: raw,
      status,
      responseBody,
      durationMs: Date.now() - started,
      ...(messageId ? { messageId } : {}),
      ...(transactionId ? { transactionId } : {}),
      ...(plan.inReplyTo ? { inReplyTo: plan.inReplyTo.messageId } : {}),
      ...(plan.fault ? { fault: plan.fault.label } : {}),
      ...(plan.edit ? { edit: plan.edit.label } : {}),
      findings,
      ...(error ? { error } : {}),
    });
  }

  /** What the counterparty answered, against what the spec says it must. */
  private judgeAnswer(route: Route, status: number, text: string, messageId: string | undefined): Finding[] {
    const f: Finding[] = [];
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return [{ severity: "error", code: "ANSWER_NOT_JSON", message: `HTTP ${status} with a body that is not JSON` }];
    }
    const isNack = isObj(body) && isObj(body["message"]) && isObj((body["message"] as JsonObject)["ack"]) && ((body["message"] as JsonObject)["ack"] as JsonObject)["status"] === "NACK";
    const describeNack = () => {
      const err = isObj(body) && isObj(body["error"]) ? (body["error"] as JsonObject) : {};
      return `NACK ${String(err["code"] ?? "")} ${String(err["message"] ?? "")}`.trim();
    };
    if (route.mode === "SYNC") {
      if (status !== 200) f.push({ severity: "error", code: "ANSWER_STATUS", message: `a SYNC action answers HTTP 200 (business body or NACK); got ${status}` });
      const check = this.opts.validator.validateAt(route.responseSchema!, body);
      if (!check.valid) {
        const first = firstSchemaError(check.errors);
        f.push({ severity: "error", code: "ANSWER_SCHEMA", message: `the answer breaks the ${route.action} response schema: ${first.message}`, fieldPath: first.fieldPath });
      }
      if (isNack) f.push({ severity: "info", code: "NACK", message: describeNack() });
      else if (route.method === "POST" && isObj(body) && isObj(body["context"]) && messageId && (body["context"] as JsonObject)["message_id"] !== messageId) {
        f.push({ severity: "error", code: "ANSWER_CONTEXT", message: "a SYNC answer must echo the request's context.message_id" });
      }
      return f;
    }
    // An acknowledgement: 202 ACK for an accepted ASYNC request; 200 for a NACK and for callback and webhook receipts.
    const ack = this.opts.validator.validateAt("/$defs/Ack", body);
    if (!ack.valid) f.push({ severity: "error", code: "ANSWER_SCHEMA", message: `the acknowledgement breaks the Ack schema: ${firstSchemaError(ack.errors).message}` });
    if (isNack) {
      if (status !== 200) f.push({ severity: "error", code: "ANSWER_STATUS", message: `a NACK is HTTP 200; got ${status}` });
      f.push({ severity: "warning", code: "NACK", message: describeNack() });
    } else if (route.kind === "operation") {
      if (status !== 202) f.push({ severity: "error", code: "ANSWER_STATUS", message: `an accepted ASYNC request is answered HTTP 202 with an ACK; got ${status}` });
    } else if (status !== 200) {
      f.push({ severity: "error", code: "ANSWER_STATUS", message: `a ${route.kind} receipt is HTTP 200 with an ACK; got ${status}` });
    }
    if (isObj(body) && isObj(body["context"]) && messageId && (body["context"] as JsonObject)["message_id"] !== messageId) {
      f.push({ severity: "error", code: "ANSWER_CONTEXT", message: "an acknowledgement echoes the received context verbatim; its message_id differs" });
    }
    return f;
  }
}
