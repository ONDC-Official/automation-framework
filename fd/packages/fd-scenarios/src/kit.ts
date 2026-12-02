/** The scenario kit: what certification scenarios are written with (requests to the issuer, callbacks, the journey's pieces), and the run's types. */
import { randomUUID } from "node:crypto";
import type { Exchange, JsonObject, OutboundFault } from "@ondc-fd/fd-edge";
import { request } from "@ondc-fd/fd-edge";
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import { authorizationHeader, generateKeyPair, istTimestamp } from "@ondc-fd/fd-wire";
import type { Coverage } from "./catalogue.ts";
import { Messenger } from "./messenger.ts";
import type { Counterparty, Endpoint } from "./messenger.ts";

export type { Endpoint };

/** What a scenario run needs: the messenger's counterparty, plus what only scenarios use. */
export interface RunTarget extends Counterparty {
  codes: ErrorCodes;
  /** The issuer's business clock, when the issuer under test is the playground's own. */
  clock?: { advance(ms: number): unknown; reset(): unknown };
  /** Registers a throwaway participant with the Registry the issuer consults (scenarios 52 and 56). */
  register?: (p: { subscriberId: string; ukId: string; publicKey: string; uri: string; role: "INVESTOR_APP" | "DEPOSIT_ISSUER" }) => void;
  /** A PAN the issuer under test holds a relationship for (scenario 2, existing customer). */
  knownPan?: string;
  /** Wait for callbacks, ms. */
  timeoutMs?: number;
}

export interface StepResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface ScenarioResult {
  number: number;
  section: string;
  text: string;
  coverage: Coverage;
  note: string;
  outcome: "pass" | "fail" | "skipped";
  reason?: string;
  steps: StepResult[];
}

export const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
export const obj = (v: unknown): JsonObject => (isObj(v) ? v : {});
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const parse = (text: string): JsonObject => {
  try {
    return obj(JSON.parse(text));
  } catch {
    return {};
  }
};
export const nack = (e: Exchange) => obj(parse(e.responseBody)["error"]);
export const amountOf = (m: unknown) => String(obj(m)["amount"]);

export class StepFailure extends Error {}
export const expect = (cond: unknown, msg: string) => {
  if (!cond) throw new StepFailure(msg);
};

export type Step = (name: string, fn: () => Promise<string>) => Promise<void>;
export type Scenario = (k: Kit, step: Step) => Promise<void>;

/** What scenarios are written with: requests to the issuer, callbacks, and the journey's pieces. */
export class Kit extends Messenger {
  declare readonly t: RunTarget;
  readonly since: number;
  constructor(t: RunTarget, since: number) {
    super(t);
    this.since = since;
  }

  get timeout() {
    return this.t.timeoutMs ?? 8000;
  }


  /** A NACK with `code` (HTTP 200, as the spec requires); returns its error. */
  expectNack(e: Exchange, code: string | ((err: JsonObject) => boolean), what = "the request"): JsonObject {
    expect(e.status !== null, `${what} was not delivered: ${e.error ?? "no answer"}`);
    const body = parse(e.responseBody);
    const err = obj(body["error"]);
    expect(obj(obj(body["message"])["ack"])["status"] === "NACK", `${what} was not refused: HTTP ${e.status} ${e.responseBody.slice(0, 160)}`);
    expect(e.status === 200, `a NACK is HTTP 200; got ${e.status}`);
    if (typeof code === "string") expect(err["code"] === code, `expected ${code}, got ${String(err["code"])} (${String(err["message"] ?? "")})`);
    else expect(code(err), `unexpected error ${String(err["code"])} ${String(err["class"])}`);
    return err;
  }

  /** The inbound callbacks or webhooks `action` picked out by `pick`, since the run started. */
  inbound(action: string, pick: (body: JsonObject) => boolean): Exchange[] {
    return this.t.evidence.since(this.since).filter((x) => x.direction === "in" && x.action === action && pick(parse(x.requestBody)));
  }

  async awaitOne(action: string, pick: (body: JsonObject) => boolean): Promise<JsonObject> {
    const until = Date.now() + this.timeout;
    while (Date.now() < until) {
      const hits = this.inbound(action, pick);
      expect(hits.length <= 1, `${hits.length} ${action} where one was expected`);
      if (hits.length === 1) return obj(parse(hits[0]!.requestBody)["message"]);
      await sleep(40);
    }
    throw new StepFailure(`no ${action} within ${this.timeout} ms`);
  }

  replyTo = (messageId: string) => (b: JsonObject) => obj(b["fdEnvelope"])["inReplyTo"] === messageId;
  forApplication = (applicationId: string) => (b: JsonObject) => obj(obj(b["fdEnvelope"])["correlation"])["applicationId"] === applicationId;
  errorOf = (m: JsonObject) => (isObj(m["error"]) ? m["error"] : undefined);


  async create(quote: JsonObject, applicationId = `APP-SC-${randomUUID().slice(0, 8).toUpperCase()}`): Promise<{ applicationId: string; exchange: Exchange; message: JsonObject }> {
    const body = this.t.simulator.compose("application_create", { applicationId, quoteId: String(quote["quoteId"]) });
    const app = obj(obj(body["message"])["application"]);
    app["depositTerms"] = { ...obj(app["depositTerms"]), principal: structuredClone(quote["requestedAmount"]!), tenure: structuredClone(quote["tenure"]!), payoutFrequency: quote["payoutFrequency"]! };
    const e = await this.send("application_create", body);
    expect(e.status === 202, `application_create: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
    const message = await this.awaitOne("on_application_create", this.replyTo(e.messageId!));
    return { applicationId, exchange: e, message };
  }


  /** Sends a guarded request (202) and returns its callback's message. */
  async guarded(action: string, applicationId: string, body: JsonObject, fault?: OutboundFault): Promise<{ exchange: Exchange; message: JsonObject }> {
    const e = await this.send(action, body, { params: { applicationId }, ...(fault ? { fault } : {}) });
    expect(e.status === 202, `${action}: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
    const route = action === "application_confirm" ? "on_application_confirm" : `on_${action}`;
    return { exchange: e, message: await this.awaitOne(route, this.replyTo(e.messageId!)) };
  }

  async read(applicationId: string): Promise<JsonObject> {
    const e = await this.send("application_read", {}, { params: { applicationId } });
    expect(e.status === 200, `application_read: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
    return obj(obj(parse(e.responseBody)["message"])["application"]);
  }

  /** Quote → create → confirm → payment → booked. Returns the booked deposit. */
  async book(change?: (m: JsonObject) => void): Promise<{ applicationId: string; quote: JsonObject; deposit: JsonObject; version: number }> {
    const { quote } = await this.quote(change);
    const { applicationId, message } = await this.create(quote);
    expect(!this.errorOf(message), `application_create was rejected: ${JSON.stringify(message["error"])}`);
    const confirmed = await this.guarded("application_confirm", applicationId, this.onApplication("application_confirm", applicationId, quote, 1));
    expect(!this.errorOf(confirmed.message), `confirm was rejected: ${JSON.stringify(confirmed.message["error"])}`);
    const paid = await this.guarded("payment_instruct", applicationId, this.onApplication("payment_instruct", applicationId, quote, Number(obj(confirmed.message["application"])["version"])));
    expect(!this.errorOf(paid.message), `payment was rejected: ${JSON.stringify(paid.message["error"])}`);
    const booked = await this.awaitOne("on_deposit_booked", this.forApplication(applicationId));
    return { applicationId, quote, deposit: obj(booked["deposit"]), version: Number(obj(booked["application"])["version"]) };
  }


  /** Registers a GRANTED consent of `purpose` naming the issuer under test (consent_grant, SYNC). Returns its id. */
  async grant(applicationId: string, purpose: string, change: (c: JsonObject) => void = () => {}): Promise<{ consentId: string; exchange: Exchange }> {
    const body = this.t.simulator.compose("consent_grant");
    const c = structuredClone(obj(((body["message"] as JsonObject)["consents"] as JsonObject[]).find((x) => x["purpose"] === purpose) ?? ((body["message"] as JsonObject)["consents"] as JsonObject[])[0]));
    const consentId = `CNS-SC-${randomUUID().slice(0, 8).toUpperCase()}`;
    Object.assign(c, { consentId, applicationId, purpose, grantedTo: this.t.issuer.subscriberId, dataFiduciary: this.t.issuer.subscriberId, capturedBy: this.t.edge.identity("INVESTOR_APP").subscriberId, capturedAt: istTimestamp(new Date(Date.now() - 60_000)), validFrom: istTimestamp(new Date(Date.now() - 60_000)), validUntil: istTimestamp(new Date(Date.now() + 3_600_000)) });
    change(c);
    (body["message"] as JsonObject)["consents"] = [c];
    return { consentId, exchange: await this.send("consent_grant", body) };
  }

  /** eligibility_check on `applicationId` under `consentId` for `pan`: the refusal (NACK or callback error) or the callback. */
  async eligibility(applicationId: string, quote: JsonObject, version: number, consentId: string, pan: string): Promise<{ error?: JsonObject; message?: JsonObject }> {
    const body = this.onApplication("eligibility_check", applicationId, quote, version);
    Object.assign(body["message"] as JsonObject, { consentId, identifiers: [{ type: "PAN", value: pan }] });
    const e = await this.send("eligibility_check", body, { params: { applicationId } });
    if (e.status === 200 && isObj(nack(e)) && nack(e)["code"]) return { error: nack(e) };
    expect(e.status === 202, `eligibility_check: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
    const message = await this.awaitOne("on_eligibility_check", this.replyTo(e.messageId!));
    const error = this.errorOf(message);
    return error ? { error, message } : { message };
  }

  /** Whether `err` is a catalogued code of `errorClass`. */
  ofClass(err: JsonObject | undefined, errorClass: string): boolean {
    return err !== undefined && this.t.codes.get(String(err["code"]))?.class === errorClass && err["class"] === errorClass;
  }

  /** A throwaway participant, registered, that signs its own requests. */
  stranger(role: "INVESTOR_APP" | "DEPOSIT_ISSUER") {
    expect(this.t.register, "this scenario needs to register a second participant with the issuer's Registry");
    const keys = generateKeyPair();
    const me = { subscriberId: `stranger-${randomUUID().slice(0, 8)}.fd.local`, ukId: "s1", ...keys, uri: `https://stranger.fd.local/fd/v0.1/${role === "INVESTOR_APP" ? "investor-app" : "issuer"}`, role };
    this.t.register!({ subscriberId: me.subscriberId, ukId: me.ukId, publicKey: keys.publicKey, uri: me.uri, role });
    const sign = (body: string) => authorizationHeader({ body, privateKey: keys.privateKey, subscriberId: me.subscriberId, uniqueKeyId: me.ukId });
    return {
      ...me,
      /** A signed GET. */
      get: (url: string) => request({ method: "GET", url, headers: { authorization: sign("") }, insecureTls: true }),
      /** A signed POST of `body`, its context rewritten as this participant's. */
      post: (url: string, body: JsonObject) => {
        const b = structuredClone(body);
        const c = obj(b["context"]);
        Object.assign(c, { message_id: randomUUID(), timestamp: istTimestamp() });
        if (role === "INVESTOR_APP") Object.assign(c, { bap_id: me.subscriberId, bap_uri: me.uri });
        else Object.assign(c, { bap_id: me.subscriberId, bap_uri: me.uri });
        const raw = JSON.stringify(b);
        return request({ method: "POST", url, body: raw, headers: { "content-type": "application/json", authorization: sign(raw) }, insecureTls: true });
      },
    };
  }
}
