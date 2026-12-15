/**
 * The first rule checks: the two layers of every FD message (ONDC `context` + FD
 * `fdEnvelope`, beside `message`) and ONDC's acknowledgement, judged against the route the
 * message travelled on. Pure: `checkEnvelope(body, route, opts)` returns findings and has no
 * side effects. An empty array means every rule here held; it says nothing about the
 * payload's business content.
 */
import type { ErrorCatalogue } from "./catalogue.js";
import { isRecord, pointer } from "./json.js";
import { FD_DOMAIN, type FdRoute, type RouteRole } from "./routes.js";
import type { Finding } from "./state.js";

/**
 * `request`: the body the route's sender posts — a request, a callback or a webhook.
 * `response`: the HTTP response to it — a SYNC action's business result, or an ACK / NACK.
 */
export type MessageLeg = "request" | "response";

export interface EnvelopeCheckOptions {
  /** Default `request`. */
  leg?: MessageLeg;
  /** The HTTP status the body travelled with, when known (response leg). */
  httpStatus?: number;
  /** The release the route table names (`table.version`); `context.version` must equal it. */
  expectedVersion?: string;
  /** The decoded path parameters the route matched; cross-checked against the correlation block. */
  pathParams?: Record<string, string>;
  /** Overrides the requirement IDs put on every finding (default: `route.requirements`). */
  requirementIds?: string[];
  /** When given, an FD `Error` in a NACK is also checked against the error catalogue. */
  catalogue?: ErrorCatalogue;
}

/** Every rule `checkEnvelope` applies, with what it means and where the spec states it. */
export const ENVELOPE_RULES = {
  "body.object": "The body is a JSON object.",
  "body.get-has-no-body": "A GET read carries no body, so no context and no fdEnvelope (Context; Ack).",
  "body.layers": "A request, callback, webhook or SYNC response carries context, fdEnvelope and message (FdEnvelope; every requestBody).",
  "body.unexpected-ack": "An acknowledgement was sent where a request, callback or webhook body is due.",
  "context.required": "context carries domain, location, version, action, bap_id, bap_uri, transaction_id, message_id, timestamp and ttl (Context.required).",
  "context.domain": "context.domain is ONDC:FIS14:FD (Context.domain).",
  "context.location": "context.location is country IND, city * (Context.location).",
  "context.version-format": "context.version is digits and dots only — 0.1.4, not 0.1.4-draft (Context.version).",
  "context.version-release": "context.version is the release the route table names.",
  "context.action-format": "context.action is lower case with underscores and never a dot (Context.action).",
  "context.action-matches-route": "context.action is the x-fd-action of the route the message was sent on (Context.action).",
  "context.uri-https": "bap_uri and bpp_uri are HTTPS (Context.bap_uri, Context.bpp_uri).",
  "context.bpp-pair": "bpp_id and bpp_uri always travel together (Context.dependentRequired).",
  "context.bpp-required": "bpp_id and bpp_uri are required except on a discovery_schemes_query sent for broadcast (Context if/then).",
  "context.id-format": "transaction_id and message_id are UUIDs; bap_id and bpp_id are hostnames (Context).",
  "context.timestamp-format": "context.timestamp is RFC 3339 with a timezone (Timestamp).",
  "context.ttl-format": "context.ttl is an ISO 8601 duration (Context.ttl).",
  "envelope.required": "fdEnvelope carries envelopeVersion, payloadVersion, mode and originatorRole (FdEnvelope.required).",
  "envelope.version": "fdEnvelope.envelopeVersion is 1.0 (FdEnvelope.envelopeVersion).",
  "envelope.mode-matches-route": "fdEnvelope.mode is the route's x-fd-mode (Transaction model).",
  "envelope.originator-role": "Every action has one direction: a non-on_ action is sent by INVESTOR_APP, an on_* action by DEPOSIT_ISSUER, and a SYNC response by the callee (FromInvestorApp; FromIssuer).",
  "envelope.callback-in-reply-to": "A callback carries fdEnvelope.inReplyTo, the message_id of the request it answers (FdEnvelope.inReplyTo).",
  "envelope.webhook-no-in-reply-to": "An unsolicited webhook carries no inReplyTo (FdEnvelope.inReplyTo).",
  "envelope.sync-in-reply-to": "On a SYNC response, inReplyTo, when present, is the request's message_id that context.message_id echoes.",
  "envelope.correlation-shape": "fdEnvelope.correlation, when present, is an object (Correlation).",
  "correlation.application-version-guard": "A request on an x-fd-version-guard: application route carries correlation.applicationVersion (Correlation.applicationVersion; FD-PROTOCOL-0011).",
  "correlation.application-id": "A message about an application carries correlation.applicationId (Correlation).",
  "correlation.application-id-consistent": "correlation.applicationId agrees with message.application.applicationId and with the path's applicationId.",
  "correlation.application-version-issuer": "An issuer message that carries an application states application.version and the same correlation.applicationVersion (Correlation.applicationVersion; Application.version).",
  "route.unknown-version-guard": "The route names a version guard this library does not know; it is not silently ignored.",
  "response.expect-ack": "An asynchronous request, a callback and a webhook are answered with an acknowledgement only (Ack202; AckOnly).",
  "ack.shape": "An acknowledgement is { context, message: { ack: { status: ACK | NACK } } } and carries no business data (Ack).",
  "ack.no-fd-envelope": "An acknowledgement carries no fdEnvelope (Ack).",
  "ack.context": "An acknowledgement echoes the received context; only a gateway NACK may omit it (Ack; GatewayNack).",
  "ack.error-presence": "error is present exactly when message.ack.status is NACK (Ack if/then/else).",
  "ack.error-shape": "A NACK's error is an FD Error (FD-<CLASS>-nnnn) or a GatewayError (type Gateway, five-digit code) (Ack.error).",
  "ack.error-catalogue": "A NACK's FD Error is valid against the Error schema and carries a registered code (Error; x-fd-error-codes).",
  "ack.async-nack-class": "A callee's NACK to an asynchronous action is of class PROTOCOL or PARTICIPANT (Ack).",
  "ack.echo-action": "An ACK echoes the context of the message it acknowledges, so its action is the route's (Ack).",
  "ack.sync-reply": "A SYNC action is answered with its result or a NACK, never a bare ACK; only the gateway's broadcast ACK of discovery_schemes_query is one (Ack).",
  "http.status": "HTTP 202 for an accepted asynchronous request, 200 for a NACK, a SYNC result and the receipt of a callback or webhook; a gateway NACK may also be 401, 413, 499, 503 or 504 (Ack; GatewayNack).",
} as const;

export type EnvelopeRule = keyof typeof ENVELOPE_RULES;

/** The `ParticipantRole` that answers for a route role: the INDEX is operated by NETWORK_ADMIN. */
function participantRole(role: RouteRole): string {
  return role === "INDEX" ? "NETWORK_ADMIN" : role;
}

/**
 * The `fdEnvelope.originatorRole` a message on this route and leg must carry: on the
 * request leg, `DEPOSIT_ISSUER` for an `on_*` action and `INVESTOR_APP` for any other
 * (`sla_escalation` included); on a SYNC response, the callee's role.
 */
export function expectedOriginatorRole(route: FdRoute, leg: MessageLeg): string {
  if (leg === "response") return participantRole(route.callee);
  return route.action.startsWith("on_") ? "DEPOSIT_ISSUER" : "INVESTOR_APP";
}

/** True when the body is ONDC-acknowledgement shaped: it has `message.ack`. */
export function isAcknowledgement(body: unknown): boolean {
  return isRecord(body) && isRecord(body.message) && "ack" in body.message;
}

const CONTEXT_REQUIRED = ["domain", "location", "version", "action", "bap_id", "bap_uri", "transaction_id", "message_id", "timestamp", "ttl"] as const;
const ENVELOPE_REQUIRED = ["envelopeVersion", "payloadVersion", "mode", "originatorRole"] as const;
const RELEASE = /^\d+(\.\d+)+$/;
const ACTION = /^[a-z][a-z0-9_]*$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
const HOSTNAME = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const TTL = /^P(?!$)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/;
const FD_CODE = /^FD-[A-Z]+-[0-9]{4}$/;
const GATEWAY_CODE = /^[0-9]{5}$/;
const GATEWAY_STATUSES = [200, 401, 413, 499, 503, 504];
const BROADCAST_ACTION = "discovery_schemes_query";

function isTimestamp(value: unknown): boolean {
  return typeof value === "string" && DATE_TIME.test(value) && !Number.isNaN(Date.parse(value));
}

class Sink {
  readonly findings: Finding[] = [];
  constructor(
    private readonly route: FdRoute,
    private readonly opts: EnvelopeCheckOptions,
    private readonly messageId: string | undefined,
  ) {}

  add(rule: EnvelopeRule, detail: string, extra: { fieldPath?: string; errorCode?: string } = {}): void {
    const finding: Finding = {
      requirementIds: [...(this.opts.requirementIds ?? this.route.requirements)],
      rule,
      detail,
      action: this.route.action,
    };
    if (extra.errorCode !== undefined) finding.errorCode = extra.errorCode;
    if (extra.fieldPath !== undefined) finding.fieldPath = extra.fieldPath;
    if (this.messageId !== undefined) finding.messageId = this.messageId;
    this.findings.push(finding);
  }
}

/**
 * Checks one message body against the route it travelled on. See `ENVELOPE_RULES` for every
 * rule; each finding names its rule and carries the route's requirement IDs.
 */
export function checkEnvelope(body: unknown, route: FdRoute, opts: EnvelopeCheckOptions = {}): Finding[] {
  const leg = opts.leg ?? "request";
  const context = isRecord(body) && isRecord(body.context) ? body.context : undefined;
  const messageId = typeof context?.message_id === "string" ? context.message_id : undefined;
  const sink = new Sink(route, opts, messageId);

  if (leg === "request") checkRequestLeg(body, route, opts, sink);
  else checkResponseLeg(body, route, opts, sink);
  return sink.findings;
}

function checkRequestLeg(body: unknown, route: FdRoute, opts: EnvelopeCheckOptions, sink: Sink): void {
  if (!route.hasBody) {
    const empty = body === undefined || body === null || body === "" || (isRecord(body) && Object.keys(body).length === 0);
    if (!empty) sink.add("body.get-has-no-body", `${route.method} ${route.path} is a bodiless read, but a body was sent`);
    return;
  }
  if (!isRecord(body)) {
    sink.add("body.object", "the body is not a JSON object");
    return;
  }
  if (isAcknowledgement(body)) {
    sink.add("body.unexpected-ack", `a ${route.kind} body is due on ${route.action}, but an acknowledgement was sent`, { fieldPath: "/message/ack" });
    return;
  }
  checkBusinessMessage(body, route, "request", opts, sink);
}

function checkResponseLeg(body: unknown, route: FdRoute, opts: EnvelopeCheckOptions, sink: Sink): void {
  if (!isRecord(body)) {
    sink.add("body.object", "the response body is not a JSON object");
    return;
  }
  const sync = route.kind === "request" && route.mode === "SYNC";
  if (isAcknowledgement(body)) {
    checkAck(body, route, sync, opts, sink);
    return;
  }
  if (!sync) {
    sink.add("response.expect-ack", `${route.action} (${route.kind}, ${route.mode}) is answered with an acknowledgement only, but the response is not one`, { fieldPath: "/message" });
    return;
  }
  checkBusinessMessage(body, route, "response", opts, sink);
  if (opts.httpStatus !== undefined && opts.httpStatus !== 200) {
    sink.add("http.status", `a SYNC result travels with HTTP 200, not ${opts.httpStatus}`);
  }
}

/** A request, callback, webhook or SYNC response: the three layers and their rules. */
function checkBusinessMessage(body: Record<string, unknown>, route: FdRoute, leg: MessageLeg, opts: EnvelopeCheckOptions, sink: Sink): void {
  for (const layer of ["context", "fdEnvelope", "message"] as const) {
    if (!isRecord(body[layer])) {
      sink.add("body.layers", layer in body ? `${layer} is not an object` : `the body has no ${layer}`, { fieldPath: pointer(layer) });
    }
  }
  const context = isRecord(body.context) ? body.context : undefined;
  const envelope = isRecord(body.fdEnvelope) ? body.fdEnvelope : undefined;
  if (context) checkContext(context, route, opts, sink);
  if (envelope) checkFdEnvelope(envelope, context, route, leg, sink);
  if (envelope) checkCorrelation(body, envelope, route, leg, opts, sink);
}

function checkContext(context: Record<string, unknown>, route: FdRoute, opts: EnvelopeCheckOptions, sink: Sink): void {
  for (const key of CONTEXT_REQUIRED) {
    if (!(key in context)) sink.add("context.required", `context.${key} is missing`, { fieldPath: pointer("context", key) });
  }
  if ("domain" in context && context.domain !== FD_DOMAIN) {
    sink.add("context.domain", `context.domain is ${JSON.stringify(context.domain)}, not ${FD_DOMAIN}`, { fieldPath: "/context/domain" });
  }
  if ("location" in context) {
    const loc = context.location;
    const country = isRecord(loc) && isRecord(loc.country) ? loc.country.code : undefined;
    const city = isRecord(loc) && isRecord(loc.city) ? loc.city.code : undefined;
    if (country !== "IND" || city !== "*") {
      sink.add("context.location", `context.location must be country IND, city *; got ${JSON.stringify(loc)}`, { fieldPath: "/context/location" });
    }
  }
  if ("version" in context) {
    if (typeof context.version !== "string" || !RELEASE.test(context.version)) {
      sink.add("context.version-format", `context.version ${JSON.stringify(context.version)} is not digits and dots only`, { fieldPath: "/context/version" });
    } else if (opts.expectedVersion !== undefined && context.version !== opts.expectedVersion) {
      sink.add("context.version-release", `context.version ${context.version} is not the release ${opts.expectedVersion}`, { fieldPath: "/context/version" });
    }
  }
  if ("action" in context) {
    if (typeof context.action !== "string" || !ACTION.test(context.action)) {
      sink.add("context.action-format", `context.action ${JSON.stringify(context.action)} is not lower case with underscores (never a dot)`, { fieldPath: "/context/action" });
    }
    if (context.action !== route.action) {
      sink.add("context.action-matches-route", `context.action ${JSON.stringify(context.action)} is not ${route.action}, the action of ${route.method} ${route.path}`, { fieldPath: "/context/action" });
    }
  }
  for (const key of ["bap_uri", "bpp_uri"] as const) {
    if (key in context && (typeof context[key] !== "string" || !(context[key] as string).startsWith("https://") || !URL.canParse(context[key] as string))) {
      sink.add("context.uri-https", `context.${key} ${JSON.stringify(context[key])} is not an https:// URI`, { fieldPath: pointer("context", key) });
    }
  }
  const hasBppId = "bpp_id" in context;
  const hasBppUri = "bpp_uri" in context;
  if (hasBppId !== hasBppUri) {
    const missing = hasBppId ? "bpp_uri" : "bpp_id";
    sink.add("context.bpp-pair", `context carries ${hasBppId ? "bpp_id" : "bpp_uri"} without ${missing}; the two travel together`, { fieldPath: pointer("context", missing) });
  }
  if (route.action !== BROADCAST_ACTION) {
    for (const key of ["bpp_id", "bpp_uri"] as const) {
      if (!(key in context)) sink.add("context.bpp-required", `context.${key} is required on ${route.action}; only a discovery_schemes_query broadcast omits it`, { fieldPath: pointer("context", key) });
    }
  }
  for (const key of ["transaction_id", "message_id"] as const) {
    if (key in context && (typeof context[key] !== "string" || !UUID.test(context[key] as string))) {
      sink.add("context.id-format", `context.${key} ${JSON.stringify(context[key])} is not a UUID`, { fieldPath: pointer("context", key) });
    }
  }
  for (const key of ["bap_id", "bpp_id"] as const) {
    if (key in context && (typeof context[key] !== "string" || !HOSTNAME.test(context[key] as string))) {
      sink.add("context.id-format", `context.${key} ${JSON.stringify(context[key])} is not a hostname (a Registry subscriber_id)`, { fieldPath: pointer("context", key) });
    }
  }
  if ("timestamp" in context && !isTimestamp(context.timestamp)) {
    sink.add("context.timestamp-format", `context.timestamp ${JSON.stringify(context.timestamp)} is not RFC 3339 with a timezone`, { fieldPath: "/context/timestamp" });
  }
  if ("ttl" in context && (typeof context.ttl !== "string" || !TTL.test(context.ttl))) {
    sink.add("context.ttl-format", `context.ttl ${JSON.stringify(context.ttl)} is not an ISO 8601 duration`, { fieldPath: "/context/ttl" });
  }
}

function checkFdEnvelope(envelope: Record<string, unknown>, context: Record<string, unknown> | undefined, route: FdRoute, leg: MessageLeg, sink: Sink): void {
  for (const key of ENVELOPE_REQUIRED) {
    if (!(key in envelope)) sink.add("envelope.required", `fdEnvelope.${key} is missing`, { fieldPath: pointer("fdEnvelope", key) });
    else if (typeof envelope[key] !== "string") sink.add("envelope.required", `fdEnvelope.${key} is not a string`, { fieldPath: pointer("fdEnvelope", key) });
  }
  if ("envelopeVersion" in envelope && envelope.envelopeVersion !== "1.0") {
    sink.add("envelope.version", `fdEnvelope.envelopeVersion ${JSON.stringify(envelope.envelopeVersion)} is not 1.0`, { fieldPath: "/fdEnvelope/envelopeVersion" });
  }
  if ("mode" in envelope && envelope.mode !== route.mode) {
    sink.add("envelope.mode-matches-route", `fdEnvelope.mode ${JSON.stringify(envelope.mode)} is not ${route.mode}, the mode ${route.action} declares`, { fieldPath: "/fdEnvelope/mode" });
  }
  const role = expectedOriginatorRole(route, leg);
  if ("originatorRole" in envelope && envelope.originatorRole !== role) {
    const why = leg === "response" ? `a ${route.action} response comes from the callee` : route.action.startsWith("on_") ? "an on_* action is sent by the issuer" : "an action without on_ is sent by the investor app";
    sink.add("envelope.originator-role", `fdEnvelope.originatorRole ${JSON.stringify(envelope.originatorRole)} is not ${role}: ${why}`, { fieldPath: "/fdEnvelope/originatorRole" });
  }
  const inReplyTo = envelope.inReplyTo;
  if (leg === "request" && route.kind === "callback") {
    if (inReplyTo === undefined) sink.add("envelope.callback-in-reply-to", `callback ${route.action} carries no fdEnvelope.inReplyTo naming the ${String(route.inReplyTo)} request`, { fieldPath: "/fdEnvelope/inReplyTo" });
    else if (typeof inReplyTo !== "string" || !UUID.test(inReplyTo)) sink.add("envelope.callback-in-reply-to", `fdEnvelope.inReplyTo ${JSON.stringify(inReplyTo)} is not a message_id (UUID)`, { fieldPath: "/fdEnvelope/inReplyTo" });
  }
  if (leg === "request" && route.kind === "webhook" && inReplyTo !== undefined) {
    sink.add("envelope.webhook-no-in-reply-to", `webhook ${route.action} is unsolicited, so it carries no inReplyTo`, { fieldPath: "/fdEnvelope/inReplyTo" });
  }
  if (leg === "response" && inReplyTo !== undefined && inReplyTo !== context?.message_id) {
    sink.add("envelope.sync-in-reply-to", `fdEnvelope.inReplyTo ${JSON.stringify(inReplyTo)} is not context.message_id ${JSON.stringify(context?.message_id)}, the request's id the response echoes`, { fieldPath: "/fdEnvelope/inReplyTo" });
  }
  if ("correlation" in envelope && !isRecord(envelope.correlation)) {
    sink.add("envelope.correlation-shape", "fdEnvelope.correlation is not an object", { fieldPath: "/fdEnvelope/correlation" });
  }
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function checkCorrelation(body: Record<string, unknown>, envelope: Record<string, unknown>, route: FdRoute, leg: MessageLeg, opts: EnvelopeCheckOptions, sink: Sink): void {
  const correlation = isRecord(envelope.correlation) ? envelope.correlation : {};
  const message = isRecord(body.message) ? body.message : {};
  const application = isRecord(message.application) ? message.application : undefined;
  const VERSION_PTR = "/fdEnvelope/correlation/applicationVersion";
  const ID_PTR = "/fdEnvelope/correlation/applicationId";

  if (leg === "request" && route.versionGuard !== null) {
    if (route.versionGuard !== "application") {
      sink.add("route.unknown-version-guard", `${route.action} declares version guard ${JSON.stringify(route.versionGuard)}, which this library does not check`);
    } else if (!positiveInteger(correlation.applicationVersion)) {
      sink.add(
        "correlation.application-version-guard",
        correlation.applicationVersion === undefined
          ? `${route.action} is version-guarded but carries no correlation.applicationVersion; the issuer rejects it as stale`
          : `correlation.applicationVersion ${JSON.stringify(correlation.applicationVersion)} is not a version (an integer ≥ 1)`,
        { fieldPath: VERSION_PTR, errorCode: "FD-PROTOCOL-0011" },
      );
    }
  }

  const aboutApplication = route.pathParams.includes("applicationId") || route.action === "application_create" || application !== undefined;
  const applicationId = correlation.applicationId;
  if (aboutApplication && (typeof applicationId !== "string" || applicationId.length === 0)) {
    sink.add("correlation.application-id", `${route.action} is about an application but carries no correlation.applicationId`, { fieldPath: ID_PTR });
  }
  if (typeof applicationId === "string") {
    if (application && typeof application.applicationId === "string" && application.applicationId !== applicationId) {
      sink.add("correlation.application-id-consistent", `correlation.applicationId ${applicationId} is not message.application.applicationId ${application.applicationId}`, { fieldPath: ID_PTR });
    }
    const fromPath = opts.pathParams?.applicationId;
    if (fromPath !== undefined && fromPath !== applicationId) {
      sink.add("correlation.application-id-consistent", `correlation.applicationId ${applicationId} is not the path's applicationId ${fromPath}`, { fieldPath: ID_PTR });
    }
  }

  if (application && expectedOriginatorRole(route, leg) === "DEPOSIT_ISSUER") {
    const version = application.version;
    const stated = correlation.applicationVersion;
    if (!positiveInteger(version)) {
      sink.add("correlation.application-version-issuer", "an application the issuer emits must state its version", { fieldPath: "/message/application/version" });
    }
    if (!positiveInteger(stated)) {
      sink.add("correlation.application-version-issuer", "an issuer message carrying an application must state correlation.applicationVersion", { fieldPath: VERSION_PTR });
    } else if (positiveInteger(version) && stated !== version) {
      sink.add("correlation.application-version-issuer", `correlation.applicationVersion ${stated} is not message.application.version ${version}`, { fieldPath: VERSION_PTR });
    }
  }
}

function checkAck(body: Record<string, unknown>, route: FdRoute, sync: boolean, opts: EnvelopeCheckOptions, sink: Sink): void {
  const message = body.message as Record<string, unknown>;
  const ack = message.ack;
  const status = isRecord(ack) ? ack.status : undefined;
  if (status !== "ACK" && status !== "NACK") {
    sink.add("ack.shape", `message.ack.status ${JSON.stringify(status)} is not ACK or NACK`, { fieldPath: "/message/ack/status" });
  }
  const extra = Object.keys(message).filter((k) => k !== "ack");
  if (extra.length > 0) {
    sink.add("ack.shape", `an acknowledgement carries no business data, but message has ${extra.join(", ")}`, { fieldPath: pointer("message", extra[0] as string) });
  }
  if ("fdEnvelope" in body) sink.add("ack.no-fd-envelope", "an acknowledgement carries no fdEnvelope", { fieldPath: "/fdEnvelope" });

  const error = body.error;
  const gateway = isRecord(error) && error.type === "Gateway";
  if (!isRecord(body.context) && !gateway) {
    sink.add("ack.context", "an acknowledgement echoes the received context; only a gateway NACK may omit it", { fieldPath: "/context" });
  }
  if (status === "NACK" && !("error" in body)) sink.add("ack.error-presence", "a NACK carries error", { fieldPath: "/error" });
  if (status === "ACK" && "error" in body) sink.add("ack.error-presence", "an ACK carries no error", { fieldPath: "/error" });

  if ("error" in body) {
    if (gateway) {
      if (typeof error.code !== "string" || !GATEWAY_CODE.test(error.code)) {
        sink.add("ack.error-shape", `a GatewayError code is five digits, not ${JSON.stringify(error.code)}`, { fieldPath: "/error/code" });
      }
    } else if (!isRecord(error) || typeof error.code !== "string" || !FD_CODE.test(error.code)) {
      sink.add("ack.error-shape", "error is neither an FD Error (code FD-<CLASS>-nnnn) nor a GatewayError (type Gateway)", { fieldPath: "/error" });
    } else {
      if (opts.catalogue) {
        for (const problem of opts.catalogue.errorProblems(error)) sink.add("ack.error-catalogue", problem, { fieldPath: "/error" });
      }
      if (status === "NACK" && route.kind === "request" && route.mode === "ASYNC_ACK_CALLBACK" && error.class !== "PROTOCOL" && error.class !== "PARTICIPANT") {
        sink.add("ack.async-nack-class", `a NACK to asynchronous ${route.action} is PROTOCOL or PARTICIPANT class, not ${JSON.stringify(error.class)}; any other rejection arrives on the callback`, { fieldPath: "/error/class" });
      }
    }
  }

  if (status === "ACK" && isRecord(body.context) && body.context.action !== route.action) {
    sink.add("ack.echo-action", `the ACK echoes context.action ${JSON.stringify(body.context.action)}, not ${route.action}`, { fieldPath: "/context/action" });
  }
  if (sync && status === "ACK" && route.action !== BROADCAST_ACTION) {
    sink.add("ack.sync-reply", `${route.action} is SYNC: it is answered with its result or a NACK, not an ACK`, { fieldPath: "/message/ack/status" });
  }

  if (opts.httpStatus !== undefined) {
    let allowed: number[];
    if (gateway) allowed = GATEWAY_STATUSES;
    else if (status === "ACK") allowed = route.kind === "request" && route.mode === "ASYNC_ACK_CALLBACK" ? [202] : [200];
    else allowed = [200];
    if (!allowed.includes(opts.httpStatus)) {
      sink.add("http.status", `${status === "ACK" ? "an ACK" : "a NACK"}${gateway ? " from the gateway" : ""} on ${route.action} travels with HTTP ${allowed.join(" or ")}, not ${opts.httpStatus}`);
    }
  }
}
