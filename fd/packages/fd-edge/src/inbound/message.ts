/**
 * Inbound stage: the message itself (a POST). In order: JSON, the action's request schema (L0),
 * context.action against the path, the release, timestamp + ttl, the recipient, the sender, and the
 * sender's URI against its registered subscriber_url. Each failure is a Rejection with its own code.
 */
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import type { Route } from "@ondc-fd/fd-routes";
import type { ErrorObject, FdValidator } from "@ondc-fd/fd-schemas";
import { messageValidity } from "@ondc-fd/fd-wire";
import type { Finding, Identity, JsonObject } from "../types.ts";
import { Rejection } from "./rejection.ts";
import type { Signer } from "./signer.ts";

const NOISE = new Set(["oneOf", "anyOf", "allOf", "if", "not"]);

/** The most specific schema error, as a JSON Pointer into the payload, and its message. */
export function firstSchemaError(errors: ErrorObject[]): { fieldPath: string; message: string } {
  const leaf = errors.filter((e) => !NOISE.has(e.keyword));
  const e = (leaf.length > 0 ? leaf : errors)[0];
  if (!e) return { fieldPath: "", message: "invalid" };
  const missing = e.keyword === "required" ? `/${String((e.params as { missingProperty?: string }).missingProperty)}` : "";
  return { fieldPath: `${e.instancePath}${missing}`, message: `${e.instancePath || "/"}${missing ? missing : ""} ${e.message ?? e.keyword}` };
}

/**
 * Whether a URI a message names lies within a registered subscriber_url: the same URI, or one
 * under it at a path boundary — `https://a.in/fd` admits `https://a.in/fd/v0.1`, not `https://a.in/fdx`.
 */
export function uriWithin(claimed: string, registered: string): boolean {
  const base = registered.replace(/\/+$/, "");
  const uri = claimed.replace(/\/+$/, "");
  return uri === base || uri.startsWith(`${base}/`);
}

export interface MessageInput {
  route: Route;
  receiver: Identity;
  method: string;
  path: string;
  body: JsonObject | null;
  parseError: string | undefined;
  signer: Signer;
  findings: Finding[];
}

export interface MessageDeps {
  codes: ErrorCodes;
  validator: FdValidator;
  release: string;
  skewSeconds: number;
  now: () => Date;
}

/** Checks a POST's body and context. Returns its context and when the message stops being valid. */
export function checkMessage(m: MessageInput, d: MessageDeps): { context: JsonObject; validUntilMs: number } {
  const t = (name: string) => d.codes.transport(name);
  if (m.parseError !== undefined || !m.body) throw new Rejection(t("BODY_NOT_JSON"), m.parseError ?? "the body is not a JSON object");
  const check = d.validator.validateAt(m.route.requestSchema!, m.body);
  if (!check.valid) {
    const first = firstSchemaError(check.errors);
    throw new Rejection(t("SCHEMA_VIOLATION"), first.message, first.fieldPath);
  }
  const c = m.body["context"] as JsonObject;
  if (c["action"] !== m.route.action) throw new Rejection(t("ACTION_PATH_MISMATCH"), `context.action is ${String(c["action"])}, but ${m.method} ${m.path} is ${m.route.action}`, "/context/action");
  if (c["version"] !== d.release) throw new Rejection(t("VERSION_UNSUPPORTED"), `context.version is ${String(c["version"])}; this workbench implements ${d.release}`, "/context/version");
  const validity = messageValidity(String(c["timestamp"]), String(c["ttl"]), d.now(), d.skewSeconds * 1000);
  if (!validity.ok) throw new Rejection(t("MESSAGE_EXPIRED"), validity.detail, "/context/timestamp");
  const validUntilMs = validity.expiresAt.getTime() + d.skewSeconds * 1000;

  const isOn = m.route.action.startsWith("on_");
  const recipientKey = isOn ? "bap_id" : "bpp_id";
  const broadcastAtIndex = m.route.action === "discovery_schemes_query" && m.receiver.role === "INDEX" && c["bpp_id"] === undefined && c["bpp_uri"] === undefined;
  if (broadcastAtIndex) {
    // The broadcast form asks the gateway to fan out; with no gateway in the path it reaches the index directly.
    m.findings.push({ severity: "info", code: "BROADCAST_AT_INDEX", message: "a broadcast discovery query (no bpp_id/bpp_uri) reached the index directly; answered as the index" });
  } else if (c[recipientKey] !== m.receiver.subscriberId) {
    throw new Rejection(t("RECIPIENT_MISMATCH"), `${recipientKey} is ${String(c[recipientKey])}; this endpoint is ${m.receiver.subscriberId}`, `/context/${recipientKey}`);
  }
  const senderKey = isOn ? "bpp_id" : "bap_id";
  if (c[senderKey] !== m.signer.subscriberId) throw new Rejection(t("SENDER_MISMATCH"), `${senderKey} is ${String(c[senderKey])}, but the message is signed by ${m.signer.subscriberId}`, `/context/${senderKey}`);
  const senderUriKey = isOn ? "bpp_uri" : "bap_uri";
  const registered = m.signer.record.subscriber_url?.replace(/\/+$/, "");
  if (registered && !uriWithin(String(c[senderUriKey]), registered)) {
    throw new Rejection(t("SENDER_MISMATCH"), `${senderUriKey} ${String(c[senderUriKey])} does not agree with ${m.signer.subscriberId}'s registered subscriber_url ${registered}`, `/context/${senderUriKey}`);
  }
  return { context: c, validUntilMs };
}
