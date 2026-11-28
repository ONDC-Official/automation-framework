import type { InboundHandler, InboundMessage, InboundOutcome, JsonObject } from "@ondc-fd/fd-edge";
import type { RouteTable } from "@ondc-fd/fd-routes";
import type { Templates } from "@ondc-fd/fd-templates";

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
const clone = <T>(v: T): T => structuredClone(v);

/** Identifier keys a counterparty's request carries and an answer must repeat. */
const ID_KEYS = ["applicationId", "quoteId", "depositId", "servicingRequestId", "grievanceId", "refundId", "eventId", "consentId", "schemeId", "rateCardId", "documentId", "subscriberId", "issuerSubscriberId"];

/** The first string value of a property named `key` anywhere in `node`, outside `context`. */
function findString(node: unknown, key: string): string | undefined {
  if (Array.isArray(node)) {
    for (const c of node) {
      const v = findString(c, key);
      if (v !== undefined) return v;
    }
    return undefined;
  }
  if (!isObj(node)) return undefined;
  if (typeof node[key] === "string") return node[key] as string;
  for (const [k, c] of Object.entries(node)) {
    if (k === "context") continue;
    const v = findString(c, key);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** Replaces every string exactly equal to a key of `map`, outside `context`. */
function replaceStrings(node: unknown, map: Map<string, string>): unknown {
  if (typeof node === "string") return map.get(node) ?? node;
  if (Array.isArray(node)) return node.map((c) => replaceStrings(c, map));
  if (!isObj(node)) return node;
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(node)) out[k] = k === "context" ? v : (replaceStrings(v, map) as JsonObject[string]);
  return out;
}

export interface PersonalizeInput {
  /** Identifier values the answer must carry: path parameters and the request's correlation. */
  ids: Record<string, string>;
  /** The application version the request was decided against, if any. */
  applicationVersion?: number;
  /** True for an issuer message that follows a state change (a callback): the version moves on by one. */
  advanceVersion: boolean;
}

/**
 * Makes a template answer this request: the template's own identifiers become the request's,
 * the envelope's correlation carries the request's identifiers, and an issuer-emitted
 * application's `version` and `correlation.applicationVersion` agree.
 */
export function personalize(template: unknown, input: PersonalizeInput): JsonObject {
  const body = clone(template) as JsonObject;
  const env = isObj(body["fdEnvelope"]) ? (body["fdEnvelope"] as JsonObject) : undefined;
  const templateCorr = env && isObj(env["correlation"]) ? (env["correlation"] as JsonObject) : {};

  const map = new Map<string, string>();
  for (const key of ID_KEYS) {
    const next = input.ids[key];
    if (next === undefined) continue;
    const old = typeof templateCorr[key] === "string" ? (templateCorr[key] as string) : findString(body, key);
    if (old !== undefined && old !== next) map.set(old, next);
  }
  const out = replaceStrings(body, map) as JsonObject;

  const outEnv = isObj(out["fdEnvelope"]) ? (out["fdEnvelope"] as JsonObject) : undefined;
  if (outEnv) {
    const corr: JsonObject = isObj(outEnv["correlation"]) ? { ...(outEnv["correlation"] as JsonObject) } : {};
    for (const key of ["applicationId", "quoteId", "depositId", "servicingRequestId", "grievanceId", "refundId", "eventId"]) {
      if (input.ids[key] !== undefined) corr[key] = input.ids[key]!;
    }
    const msg = isObj(out["message"]) ? (out["message"] as JsonObject) : undefined;
    const app = msg && isObj(msg["application"]) ? (msg["application"] as JsonObject) : undefined;
    if (app) {
      const base = input.applicationVersion ?? (typeof app["version"] === "number" ? (app["version"] as number) : 1);
      const version = input.advanceVersion ? base + 1 : base;
      app["version"] = version;
      corr["applicationVersion"] = version;
    } else if (input.applicationVersion !== undefined && "applicationVersion" in corr) {
      corr["applicationVersion"] = input.advanceVersion ? input.applicationVersion + 1 : input.applicationVersion;
    }
    outEnv["correlation"] = corr;
  }
  return out;
}

export interface SimulatorOptions {
  templates: Templates;
  routes: RouteTable;
  /** Delay before an ASYNC request's callback is sent. */
  callbackDelayMs?: number;
}

/**
 * Plays the workbench's side of an exchange from the generated templates. It answers every
 * SYNC request, acknowledges every ASYNC request and schedules its callback, and receives
 * callbacks and webhooks. Answers are schema-valid and carry the caller's identifiers; their
 * business content is the worked example's — the engine (next phase) makes it computed.
 */
export class Simulator implements InboundHandler {
  private readonly opts: SimulatorOptions;

  constructor(opts: SimulatorOptions) {
    this.opts = opts;
  }

  private idsOf(msg: InboundMessage): { ids: Record<string, string>; applicationVersion?: number } {
    const ids: Record<string, string> = { ...msg.params };
    const env = msg.body && isObj(msg.body["fdEnvelope"]) ? (msg.body["fdEnvelope"] as JsonObject) : undefined;
    const corr = env && isObj(env["correlation"]) ? (env["correlation"] as JsonObject) : {};
    for (const [k, v] of Object.entries(corr)) if (typeof v === "string") ids[k] = v;
    // An application the caller sends carries its own id even before correlation does.
    const app = msg.body && isObj(msg.body["message"]) && isObj((msg.body["message"] as JsonObject)["application"]) ? ((msg.body["message"] as JsonObject)["application"] as JsonObject) : undefined;
    if (app && typeof app["applicationId"] === "string" && ids["applicationId"] === undefined) ids["applicationId"] = app["applicationId"];
    const out: { ids: Record<string, string>; applicationVersion?: number } = { ids };
    if (typeof corr["applicationVersion"] === "number") out.applicationVersion = corr["applicationVersion"];
    return out;
  }

  async handle(msg: InboundMessage): Promise<InboundOutcome> {
    const { route } = msg;
    if (route.kind !== "operation") return { kind: "received" };
    const entry = this.opts.templates.templates[route.action];
    const { ids, applicationVersion } = this.idsOf(msg);

    if (route.mode === "SYNC") {
      if (!entry?.response) throw new Error(`no response template for ${route.action}`);
      return { kind: "sync", body: personalize(entry.response.body, { ids, ...(applicationVersion !== undefined ? { applicationVersion } : {}), advanceVersion: false }) };
    }

    const cbAction = route.callback;
    const cb = cbAction ? this.opts.templates.templates[cbAction]?.request : undefined;
    if (!cbAction || !cb) throw new Error(`no callback template for ${route.action}`);
    const ctx = msg.body!["context"] as JsonObject;
    return {
      kind: "async",
      followUps: [
        {
          action: cbAction,
          toUri: String(ctx["bap_uri"]),
          toSubscriberId: String(ctx["bap_id"]),
          body: personalize(cb.body, { ids, ...(applicationVersion !== undefined ? { applicationVersion } : {}), advanceVersion: true }),
          inReplyTo: { messageId: String(ctx["message_id"]), transactionId: String(ctx["transaction_id"]), context: ctx },
          delayMs: this.opts.callbackDelayMs ?? 300,
        },
      ],
    };
  }

  /** A body for the workbench to send for `action`, from its template, with `ids` substituted. */
  compose(action: string, ids: Record<string, string> = {}, applicationVersion?: number): JsonObject {
    const t = this.opts.templates.templates[action]?.request;
    if (!t) throw new Error(`${action} has no request body template`);
    return personalize(t.body, { ids, ...(applicationVersion !== undefined ? { applicationVersion } : {}), advanceVersion: false });
  }
}
