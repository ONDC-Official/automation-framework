import type { InboundHandler, InboundMessage, InboundOutcome, JsonObject } from "@ondc-fd/fd-edge";
import type { RouteTable } from "@ondc-fd/fd-routes";
import type { Templates } from "@ondc-fd/fd-templates";

import { personalize } from "./personalize.ts";
export { personalize } from "./personalize.ts";
export type { PersonalizeInput } from "./personalize.ts";
export { IssuerModel, loadRateCard, withdrawalTermsOf } from "./issuer.ts";
export { TestClock } from "./clock.ts";
import type { IssuerModel } from "./issuer.ts";

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);

export interface SimulatorOptions {
  templates: Templates;
  routes: RouteTable;
  /** When given, the workbench issuer (and the index's scheme and rate card) answer from the engine. */
  issuer?: IssuerModel;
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
    const issuer = this.opts.issuer;
    if (issuer && msg.receiver.role === "DEPOSIT_ISSUER") {
      const computed = issuer.handle(msg);
      if (computed) return computed;
    }
    if (issuer && msg.receiver.role === "INDEX") {
      const answered = this.fromIndex(msg, issuer);
      if (answered) return answered;
    }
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

  /** The index serves the playground issuer's own scheme and rate card, so discovery and quotes agree. */
  private fromIndex(msg: InboundMessage, issuer: IssuerModel): InboundOutcome | undefined {
    const t = this.opts.templates.templates[msg.route.action]?.response;
    if (!t) return undefined;
    const body = personalize(t.body, { ids: {}, advanceVersion: false });
    const m = body["message"] as JsonObject;
    if (msg.route.action === "discovery_scheme_read" && msg.params["schemeId"] === issuer.scheme["schemeId"]) {
      m["scheme"] = structuredClone(issuer.scheme);
      return { kind: "sync", body };
    }
    if (msg.route.action === "discovery_ratecard_read" && msg.params["rateCardId"] === issuer.rateCard["rateCardId"]) {
      m["rateCard"] = structuredClone(issuer.rateCard);
      return { kind: "sync", body };
    }
    return undefined;
  }

  /** A body for the workbench to send for `action`, from its template, with `ids` substituted. */
  compose(action: string, ids: Record<string, string> = {}, applicationVersion?: number): JsonObject {
    const t = this.opts.templates.templates[action]?.request;
    if (!t) throw new Error(`${action} has no request body template`);
    return personalize(t.body, { ids, ...(applicationVersion !== undefined ? { applicationVersion } : {}), advanceVersion: false });
  }
}
