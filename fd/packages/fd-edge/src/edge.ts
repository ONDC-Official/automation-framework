import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ErrorCode, ErrorCodes } from "@ondc-fd/fd-errors";
import type { Role, Route, RouteTable } from "@ondc-fd/fd-routes";
import { buildPath, RouteMatcher } from "@ondc-fd/fd-routes";
import type { FdValidator } from "@ondc-fd/fd-schemas";
import { authorizationHeader, bodyDigest, istTimestamp } from "@ondc-fd/fd-wire";
import type { Evidence, Exchange } from "./evidence.ts";
import { BodyTooLargeError, readBody, request } from "./http.ts";
import type { Registry } from "./registry.ts";
import { answer } from "./inbound/answer.ts";
import { checkMessage, firstSchemaError, uriWithin } from "./inbound/message.ts";
import { Rejection } from "./inbound/rejection.ts";
import { ReplayStore } from "./inbound/replay.ts";
import type { Stored } from "./inbound/replay.ts";
import { identifySigner } from "./inbound/signer.ts";
import type { Finding, Identity, InboundHandler, InboundOutcome, InboundPolicy, JsonObject, OutboundPlan, RegistryRecord } from "./types.ts";

export { firstSchemaError, uriWithin };
export type { Stored };

/** A body as JSON: the object, or why it is not one. */
function parseBody(text: string): { body: JsonObject | null; parseError: string | undefined } {
  try {
    const v: unknown = JSON.parse(text);
    return { body: v !== null && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : null, parseError: undefined };
  } catch (e) {
    return { body: null, parseError: (e as Error).message };
  }
}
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
const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
const obliged = (role: Role) => (role === "DEPOSIT_ISSUER" ? "N-02 DEPOSIT_ISSUER" : role === "INVESTOR_APP" ? "N-01 INVESTOR_APP" : "INDEX");

/**
 * The FD edge: serves every FD action at its spec path under `/fd/v0.1/<role>`, for each role
 * it holds an identity for, and sends the workbench's own messages. Inbound, in order (each stage
 * in its own module under `inbound/`):
 *
 *   1. route                      the path names an action for a role the workbench plays
 *   2. size                       the body is at most 8 MiB
 *   3. signer      signer.ts      the signature verifies with the Registry's key
 *   4. message     message.ts     JSON, schema, action ↔ path, version, ttl, recipient, sender
 *   5. replay      replay.ts      the same message again gets its original answer
 *   6. policy                     the deployment's own checks (the website session's settings)
 *   7. handler                    the bank, index or investor app decides
 *   8. answer      answer.ts      the SYNC result (checked against its schema) or an ACK
 *
 * Every rejection is a `NACK` with HTTP 200 and a catalogued code, as an FD rejection travels.
 */
export class FdEdge {
  readonly release: string;
  readonly routes: RouteTable;
  private readonly matcher: RouteMatcher;
  private readonly opts: EdgeOptions;
  private readonly replays: ReplayStore;
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(opts: EdgeOptions) {
    this.opts = opts;
    this.routes = opts.routes;
    this.matcher = new RouteMatcher(opts.routes.routes);
    this.release = opts.routes.spec.version.replace(/-.*$/, "");
    this.replays = new ReplayStore(() => this.now());
  }

  private now(): Date {
    return this.opts.now ? this.opts.now() : new Date();
  }

  private get skewSeconds(): number {
    return this.opts.skewSeconds ?? 30;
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

  /** The replay store (answers to messages still inside their validity window), kept across a restart. */
  replaySnapshot(): [string, Stored][] {
    return this.replays.snapshot();
  }

  /** Restores what `replaySnapshot()` wrote; records already expired are dropped. */
  restoreReplays(entries: [string, Stored][]): void {
    this.replays.restore(entries);
  }

  replayStoreSize(): number {
    return this.replays.size();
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

    // 1. route
    if (!role || !identity) return finish(404, JSON.stringify({ error: `the workbench plays no role at /fd/v0.1/${segment}` }));
    const match = this.matcher.match(method, path, role);
    if (!match) return finish(404, JSON.stringify({ error: `no FD action is served at ${method} ${path} for ${role}` }));
    const { route, params } = match;

    // 2. size
    let raw: Buffer;
    try {
      raw = await readBody(req, MAX_BODY_BYTES);
    } catch (e) {
      if (!(e instanceof BodyTooLargeError)) throw e;
      const code = this.opts.codes.transport("MESSAGE_TOO_LARGE");
      findings.push({ severity: "error", code: code.code, message: e.message });
      return finish(200, JSON.stringify(this.nack({}, code, e.message, route.sender)), { action: route.action });
    }
    const text = raw.toString("utf8");
    const { body, parseError } = method === "GET" ? { body: null, parseError: undefined } : parseBody(text);
    const ctx = body && isObj(body["context"]) ? (body["context"] as JsonObject) : undefined;

    let signerRecord: RegistryRecord | undefined;
    let reserved: string | undefined;
    try {
      // 3. signer
      const { signer, verified } = await identifySigner(
        { route, receiver: identity, authorization, raw, claimed: counterparty, context: ctx, findings, onRecord: (r) => (signerRecord = r) },
        { codes: this.opts.codes, registry: this.opts.registry, ...(this.opts.policy ? { policy: this.opts.policy } : {}), skewSeconds: this.skewSeconds, now: () => this.now() },
      );
      counterparty = signer.subscriberId;
      counterpartyVerified = verified;

      let replyContext: JsonObject;
      let storeKey: string | undefined;
      let validUntilMs = 0;
      const digest = bodyDigest(raw);
      if (method === "GET") {
        if (raw.length > 0) findings.push({ severity: "warning", code: "GET_WITH_BODY", message: "a GET read carries no body; the body was ignored" });
        replyContext = this.getContext(route, identity, signer.record);
      } else {
        // 4. message
        const checked = checkMessage({ route, receiver: identity, method, path, body, parseError, signer, findings }, { codes: this.opts.codes, validator: this.opts.validator, release: this.release, skewSeconds: this.skewSeconds, now: () => this.now() });
        replyContext = checked.context;
        validUntilMs = checked.validUntilMs;
        // 5. replay
        storeKey = `${signer.subscriberId}|${identity.subscriberId}|${route.action}|${String(replyContext["message_id"])}`;
        const prior = await this.replays.lookup(storeKey, digest, String(replyContext["message_id"]), this.opts.codes);
        if (prior) {
          findings.push({ severity: "info", code: "REPLAY", message: `repeated message_id; the original response (exchange #${prior.seq}) is replayed` });
          return finish(prior.status, prior.body, { action: route.action, replayOf: prior.seq, ...this.ids(replyContext) }, text);
        }
        // 6. policy
        const refused = this.opts.policy?.check ? await this.opts.policy.check({ receiver: identity, route, body: body!, context: replyContext, signerId: signer.subscriberId }) : undefined;
        if (refused) throw new Rejection(this.opts.codes.transport(refused.transport), refused.message, refused.fieldPath);
        this.replays.reserve(storeKey, digest);
        reserved = storeKey;
      }

      // 7. handler
      let outcome: InboundOutcome;
      try {
        const query = Object.fromEntries(new URL(fullUrl, "https://localhost").searchParams);
        outcome = await this.opts.handler.handle({ receiver: identity, route, params, query, body, signer });
      } catch (e) {
        findings.push({ severity: "error", code: "WORKBENCH_DEFECT", message: `the simulator failed: ${(e as Error).message}` });
        throw new Rejection(this.opts.codes.transport("INTERNAL_ERROR"), "the workbench could not produce an answer");
      }

      // 8. answer
      const out = answer(route, method, replyContext, outcome, findings, { codes: this.opts.codes, validator: this.opts.validator, now: () => this.now() });
      for (const plan of out.followUps) this.schedule(identity.role, plan);
      const outText = JSON.stringify(out.body);
      finish(out.status, outText, { action: route.action, ...this.ids(method === "GET" ? replyContext : ctx) }, text);
      if (storeKey) {
        this.replays.commit(storeKey, { digest, status: out.status, body: outText, seq: this.lastSeq(), validUntilMs });
        reserved = undefined;
      }
    } catch (e) {
      // A rejected message stores nothing, so a retry is checked afresh; a concurrent duplicate
      // waiting on this one is released and processed on its own.
      if (reserved) this.replays.release(reserved);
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
