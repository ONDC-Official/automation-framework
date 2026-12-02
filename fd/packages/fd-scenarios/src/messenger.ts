/**
 * The investor app's messenger: sends requests to an issuer (or the index) through the workbench's
 * edge, and composes the bodies every journey needs. It asks only for what it uses (`Counterparty`),
 * so the website's flows (the FD workbench) and the certification scenarios (`Kit`) share it without
 * depending on each other.
 */
import { randomUUID } from "node:crypto";
import type { Evidence, Exchange, FdEdge, JsonObject, OutboundFault, OutboundPlan } from "@ondc-fd/fd-edge";
import type { Simulator } from "@ondc-fd/fd-simulator";

export interface Endpoint {
  subscriberId: string;
  uri: string;
}

/** What sending as the investor app needs: the edge, its evidence, a body composer, and where to send. */
export interface Counterparty {
  /** The workbench's edge; requests go out as its INVESTOR_APP. */
  edge: FdEdge;
  /** Where the edge records every exchange. */
  evidence: Evidence;
  /** Composes request bodies from the spec's templates. */
  simulator: Simulator;
  /** The issuer requests go to. */
  issuer: Endpoint;
  /** The index, for discovery. */
  index: Endpoint;
}

export interface SendOptions {
  params?: Record<string, string>;
  query?: Record<string, string>;
  fault?: OutboundFault;
  edit?: OutboundPlan["edit"];
  to?: Endpoint;
}

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): JsonObject => (isObj(v) ? v : {});
const parse = (text: string): JsonObject => {
  try {
    return obj(JSON.parse(text));
  } catch {
    return {};
  }
};

export class Messenger {
  readonly t: Counterparty;
  constructor(t: Counterparty) {
    this.t = t;
  }

  send(action: string, body: JsonObject, opts: SendOptions = {}): Promise<Exchange> {
    const to = opts.to ?? this.t.issuer;
    return this.t.edge.send("INVESTOR_APP", { action, toUri: to.uri, toSubscriberId: to.subscriberId, body, ...(opts.params ? { params: opts.params } : {}), ...(opts.query ? { query: opts.query } : {}), ...(opts.fault ? { fault: opts.fault } : {}), ...(opts.edit ? { edit: opts.edit } : {}) });
  }

  /** A quote from the issuer (SYNC). Throws when it is not answered with a quote. */
  async quote(change: (m: JsonObject) => void = () => {}): Promise<{ exchange: Exchange; quote: JsonObject }> {
    const body = this.t.simulator.compose("quote_request");
    change(body["message"] as JsonObject);
    const e = await this.send("quote_request", body);
    if (!(e.status === 200 && !isObj(parse(e.responseBody)["error"]))) {
      throw new Error(`quote_request: HTTP ${e.status} ${e.error ?? e.responseBody.slice(0, 200)} ${e.status === null ? e.findings.map((f) => `${f.code} ${f.message}`).join("; ") : ""}`);
    }
    return { exchange: e, quote: obj(obj(parse(e.responseBody)["message"])["quote"]) };
  }

  /** A body for a version-guarded `action` on `applicationId`, decided against `version`, citing `quote`. */
  onApplication(action: string, applicationId: string, quote: JsonObject, version: number): JsonObject {
    const body = this.t.simulator.compose(action, { applicationId, quoteId: String(quote["quoteId"]) }, version);
    const m = body["message"] as JsonObject;
    if ("quoteId" in m) m["quoteId"] = quote["quoteId"]!;
    if ("quoteDigest" in m || action === "application_confirm") m["quoteDigest"] = structuredClone(quote["termsDigest"]!);
    if (isObj(m["depositTerms"])) m["depositTerms"] = { ...m["depositTerms"], principal: structuredClone(quote["requestedAmount"]!), tenure: structuredClone(quote["tenure"]!), payoutFrequency: quote["payoutFrequency"]! };
    if (isObj(m["paymentInstruction"])) Object.assign(m["paymentInstruction"], { applicationId, amount: structuredClone(quote["requestedAmount"]!), paymentInstructionId: `PAY-SC-${randomUUID().slice(0, 8)}` });
    return body;
  }

  /** A preview on `depositId`. */
  preview(depositId: string, message: JsonObject, fault?: OutboundFault): Promise<Exchange> {
    const body = this.t.simulator.compose("servicing_request_preview", { depositId });
    body["message"] = message;
    return this.send("servicing_request_preview", body, { params: { depositId }, ...(fault ? { fault } : {}) });
  }
}
