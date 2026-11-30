/**
 * Runs certification scenarios against an issuer, with the workbench as the investor app.
 * Each scenario is a list of steps; a scenario stops at its first failed step. Callbacks are
 * awaited in the workbench's evidence log. Scenarios that move the business clock run only when
 * the issuer under test is the playground's own (`clock` given).
 */
import { randomUUID } from "node:crypto";
import type { Evidence, Exchange, FdEdge, JsonObject, OutboundFault, OutboundPlan } from "@ondc-fd/fd-edge";
import { request } from "@ondc-fd/fd-edge";
import { accrue, formatDate, parseDate, Ratio } from "@ondc-fd/fd-engine";
import type { CompoundingFrequency, DayCountConvention, PayoutFrequency, RoundingRule } from "@ondc-fd/fd-engine";
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import type { Simulator } from "@ondc-fd/fd-simulator";
import { authorizationHeader, generateKeyPair, istTimestamp } from "@ondc-fd/fd-wire";
import { loadCatalogue } from "./catalogue.ts";
import type { Coverage, ScenarioInfo } from "./catalogue.ts";
import { faults } from "./faults.ts";

export interface Endpoint {
  subscriberId: string;
  uri: string;
}

export interface RunTarget {
  /** The workbench's edge; scenarios send as its INVESTOR_APP. */
  edge: FdEdge;
  /** Where the workbench records exchanges, callbacks to its investor app included. */
  evidence: Evidence;
  /** Composes request bodies from the spec's templates. */
  simulator: Simulator;
  codes: ErrorCodes;
  /** The issuer under test. */
  issuer: Endpoint;
  /** The index, for discovery. */
  index: Endpoint;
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

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): JsonObject => (isObj(v) ? v : {});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const parse = (text: string): JsonObject => {
  try {
    return obj(JSON.parse(text));
  } catch {
    return {};
  }
};
const nack = (e: Exchange) => obj(parse(e.responseBody)["error"]);
const amountOf = (m: unknown) => String(obj(m)["amount"]);

class StepFailure extends Error {}
const expect = (cond: unknown, msg: string) => {
  if (!cond) throw new StepFailure(msg);
};

type Step = (name: string, fn: () => Promise<string>) => Promise<void>;
type Scenario = (k: Kit, step: Step) => Promise<void>;

/** What scenarios are written with: requests to the issuer, callbacks, and the journey's pieces. */
export class Kit {
  readonly t: RunTarget;
  readonly since: number;
  constructor(t: RunTarget, since: number) {
    this.t = t;
    this.since = since;
  }

  get timeout() {
    return this.t.timeoutMs ?? 8000;
  }

  send(action: string, body: JsonObject, opts: { params?: Record<string, string>; query?: Record<string, string>; fault?: OutboundFault; edit?: OutboundPlan["edit"]; to?: Endpoint } = {}): Promise<Exchange> {
    const to = opts.to ?? this.t.issuer;
    return this.t.edge.send("INVESTOR_APP", { action, toUri: to.uri, toSubscriberId: to.subscriberId, body, ...(opts.params ? { params: opts.params } : {}), ...(opts.query ? { query: opts.query } : {}), ...(opts.fault ? { fault: opts.fault } : {}), ...(opts.edit ? { edit: opts.edit } : {}) });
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

  async quote(change: (m: JsonObject) => void = () => {}): Promise<{ exchange: Exchange; quote: JsonObject }> {
    const body = this.t.simulator.compose("quote_request");
    change(body["message"] as JsonObject);
    const e = await this.send("quote_request", body);
    expect(e.status === 200 && !isObj(parse(e.responseBody)["error"]), `quote_request: HTTP ${e.status} ${e.error ?? e.responseBody.slice(0, 200)} ${e.status === null ? e.findings.map((f) => `${f.code} ${f.message}`).join("; ") : ""}`);
    return { exchange: e, quote: obj(obj(parse(e.responseBody)["message"])["quote"]) };
  }

  async create(quote: JsonObject, applicationId = `APP-SC-${randomUUID().slice(0, 8).toUpperCase()}`): Promise<{ applicationId: string; exchange: Exchange; message: JsonObject }> {
    const body = this.t.simulator.compose("application_create", { applicationId, quoteId: String(quote["quoteId"]) });
    const app = obj(obj(body["message"])["application"]);
    app["depositTerms"] = { ...obj(app["depositTerms"]), principal: structuredClone(quote["requestedAmount"]!), tenure: structuredClone(quote["tenure"]!), payoutFrequency: quote["payoutFrequency"]! };
    const e = await this.send("application_create", body);
    expect(e.status === 202, `application_create: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
    const message = await this.awaitOne("on_application_create", this.replyTo(e.messageId!));
    return { applicationId, exchange: e, message };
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

  /** A preview on `depositId`. */
  preview(depositId: string, message: JsonObject, fault?: OutboundFault): Promise<Exchange> {
    const body = this.t.simulator.compose("servicing_request_preview", { depositId });
    body["message"] = message;
    return this.send("servicing_request_preview", body, { params: { depositId }, ...(fault ? { fault } : {}) });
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

// ── the scenarios ───────────────────────────────────────────────────────────────────────────

const WORKED_DEPOSIT = "FD-EXBANK-0000912233";

const SCENARIOS: Record<number, Scenario> = {
  1: async (k, step) => {
    let applicationId = "";
    let quote: JsonObject = {};
    let version = 1;
    await step("quote and create", async () => {
      ({ quote } = await k.quote());
      const c = await k.create(quote);
      applicationId = c.applicationId;
      expect(!k.errorOf(c.message) && obj(c.message["application"])["state"] === "QUOTED", `create: ${JSON.stringify(c.message["error"] ?? obj(c.message["application"])["state"])}`);
      return `${applicationId} QUOTED v1`;
    });
    for (const action of ["kyc_initiate", "party_submit", "application_confirm"]) {
      await step(`${action} accepted, the version moves on`, async () => {
        const { message } = await k.guarded(action, applicationId, k.onApplication(action, applicationId, quote, version));
        expect(!k.errorOf(message), `rejected: ${JSON.stringify(message["error"])}`);
        const v = Number(obj(message["application"])["version"]);
        expect(v === version + 1, `version ${v}, expected ${version + 1}`);
        version = v;
        return `${String(obj(message["application"])["state"])} v${v}`;
      });
    }
    await step("payment realised, deposit booked at the quoted amount", async () => {
      const { message } = await k.guarded("payment_instruct", applicationId, k.onApplication("payment_instruct", applicationId, quote, version));
      expect(!k.errorOf(message), `rejected: ${JSON.stringify(message["error"])}`);
      const booked = await k.awaitOne("on_deposit_booked", k.forApplication(applicationId));
      const d = obj(booked["deposit"]);
      expect(amountOf(d["maturityAmount"]) === amountOf(quote["projectedMaturityAmount"]), `booked at ${amountOf(d["maturityAmount"])}, quoted ${amountOf(quote["projectedMaturityAmount"])}`);
      return `${String(d["depositId"])} BOOKED`;
    });
  },

  2: async (k, step) => {
    const pan = k.t.knownPan!;
    let applicationId = "";
    let quote: JsonObject = {};
    let version = 1;
    await step("quote and create", async () => {
      ({ quote } = await k.quote());
      const c = await k.create(quote);
      applicationId = c.applicationId;
      expect(!k.errorOf(c.message), `create: ${JSON.stringify(c.message["error"])}`);
      return `${applicationId} QUOTED v1`;
    });
    await step("an ELIGIBILITY_CHECK consent naming the issuer, then eligibility_check → ETB_CONFIRMED", async () => {
      const { consentId, exchange } = await k.grant(applicationId, "ELIGIBILITY_CHECK");
      expect(exchange.status === 200 && !isObj(nack(exchange)["code"] ? nack(exchange) : undefined), `consent_grant: ${exchange.responseBody.slice(0, 200)}`);
      const r = await k.eligibility(applicationId, quote, version, consentId, pan);
      expect(!r.error, `refused: ${JSON.stringify(r.error)}`);
      const status = obj(r.message!["eligibility"])["status"];
      expect(status === "ETB_CONFIRMED", `eligibility ${String(status)}`);
      version = Number(obj(r.message!["application"])["version"]);
      return `ETB_CONFIRMED, v${version}`;
    });
    await step("the abbreviated journey: confirm and fund with no party or KYC step, booked as quoted", async () => {
      const confirmed = await k.guarded("application_confirm", applicationId, k.onApplication("application_confirm", applicationId, quote, version));
      expect(!k.errorOf(confirmed.message), `confirm: ${JSON.stringify(confirmed.message["error"])}`);
      const paid = await k.guarded("payment_instruct", applicationId, k.onApplication("payment_instruct", applicationId, quote, Number(obj(confirmed.message["application"])["version"])));
      expect(!k.errorOf(paid.message), `payment: ${JSON.stringify(paid.message["error"])}`);
      const booked = await k.awaitOne("on_deposit_booked", k.forApplication(applicationId));
      const deposit = obj(booked["deposit"]);
      expect(amountOf(deposit["maturityAmount"]) === amountOf(quote["projectedMaturityAmount"]), `maturity ${amountOf(deposit["maturityAmount"])} vs quoted ${amountOf(quote["projectedMaturityAmount"])}`);
      return `${String(deposit["depositId"])} at ${amountOf(deposit["maturityAmount"])}`;
    });
  },

  3: async (k, step) => {
    let deposit: JsonObject = {};
    await step("book a two-year deposit paying quarterly", async () => {
      ({ deposit } = await k.book((m) => {
        m["customerCategory"] = "GENERAL";
        Object.assign(m["depositTerms"] as JsonObject, { payoutFrequency: "QUARTERLY", tenure: { duration: 2, unit: "YEAR" }, principal: { amount: "300000.00", currency: "INR", minorUnits: 2 } });
      }));
      return `${String(deposit["depositId"])} at ${String(obj(deposit["rate"])["value"])}%`;
    });
    await step("eight quarterly payouts, each recomputed; maturity amount is the principal", async () => {
      const lines = (deposit["payoutSchedule"] as JsonObject[]) ?? [];
      expect(lines.length === 8, `${lines.length} payouts, expected 8`);
      const c = obj(deposit["compounding"]);
      const basis = { principal: Ratio.decimal(amountOf(deposit["principal"])), rate: Ratio.percent(String(obj(deposit["rate"])["value"])), valueDate: parseDate(String(deposit["valueDate"])), frequency: c["frequency"] as CompoundingFrequency, dayCount: c["dayCountConvention"] as DayCountConvention, rounding: c["roundingRule"] as RoundingRule, payout: "QUARTERLY" as PayoutFrequency };
      const expected = accrue(basis, parseDate(String(deposit["maturityDate"]))).lines;
      lines.forEach((l, i) => {
        expect(l["dueDate"] === formatDate(expected[i]!.end), `payout ${i + 1} due ${String(l["dueDate"])}, expected ${formatDate(expected[i]!.end)}`);
        expect(amountOf(l["grossInterest"]) === expected[i]!.interest.toFixed(2), `payout ${i + 1} is ${amountOf(l["grossInterest"])}, expected ${expected[i]!.interest.toFixed(2)}`);
      });
      expect(amountOf(deposit["maturityAmount"]) === amountOf(deposit["principal"]), `maturity amount ${amountOf(deposit["maturityAmount"])} is not the principal`);
      return `${lines.map((l) => amountOf(l["grossInterest"])).join(", ")}`;
    });
  },

  6: async (k, step) => {
    let quote: JsonObject = {};
    let applicationId = "";
    await step("quote and create: QUOTED v1", async () => {
      ({ quote } = await k.quote());
      ({ applicationId } = await k.create(quote));
      return applicationId;
    });
    await step("the quote expires (test clock +46 min); confirm is refused with FD-PRODUCT-0007", async () => {
      k.t.clock!.advance(46 * 60_000);
      const { message } = await k.guarded("application_confirm", applicationId, k.onApplication("application_confirm", applicationId, quote, 1));
      expect(k.errorOf(message)?.["code"] === "FD-PRODUCT-0007", `got ${String(k.errorOf(message)?.["code"] ?? "no error")}`);
      const app = await k.read(applicationId);
      expect(app["state"] === "QUOTE_EXPIRED", `application ${String(app["state"])}`);
      return `QUOTE_EXPIRED v${String(app["version"])}`;
    });
    await step("a re-quote carries previousQuoteId and a new digest", async () => {
      const { quote: again } = await k.quote((m) => (m["previousQuoteId"] = quote["quoteId"]!));
      expect(again["previousQuoteId"] === quote["quoteId"], `previousQuoteId ${String(again["previousQuoteId"])}`);
      expect(obj(again["termsDigest"])["value"] !== obj(quote["termsDigest"])["value"], "the re-quote reuses the old digest");
      return `${String(again["quoteId"])} replaces ${String(quote["quoteId"])}`;
    });
  },

  7: async (k, step) => {
    let applicationId = "";
    let quote: JsonObject = {};
    let token = "";
    let held: JsonObject = {};
    await step("quote, create and start KYC, then abandon", async () => {
      ({ quote } = await k.quote());
      const c = await k.create(quote);
      applicationId = c.applicationId;
      token = String(obj(c.message["application"])["resumeToken"] ?? "");
      expect(token !== "", "the application carries no resumeToken: it must be resumable across sessions and devices");
      const { message } = await k.guarded("kyc_initiate", applicationId, k.onApplication("kyc_initiate", applicationId, quote, 1));
      expect(!k.errorOf(message), `kyc_initiate: ${JSON.stringify(message["error"])}`);
      held = obj(message["application"]);
      return `${applicationId} v${String(held["version"])}, token held`;
    });
    await step("application_resume with the token alone → the same application and the next step", async () => {
      const body = k.t.simulator.compose("application_resume", { applicationId });
      (body["message"] as JsonObject)["resumeToken"] = token;
      const e = await k.send("application_resume", body, { params: { applicationId } });
      const m = obj(parse(e.responseBody)["message"]);
      expect(e.status === 200 && isObj(m["application"]), `application_resume: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
      const app = obj(m["application"]);
      expect(app["applicationId"] === applicationId && app["version"] === held["version"] && app["state"] === held["state"], `resumed ${String(app["applicationId"])} v${String(app["version"])} ${String(app["state"])}; held v${String(held["version"])} ${String(held["state"])}`);
      const next = String(m["nextAction"] ?? "");
      expect(k.t.simulator.isAction(next), `nextAction ${next} is not an x-fd-action`);
      expect(m["quoteStillValid"] !== false, "the quote is still valid");
      return `${String(app["state"])} v${String(app["version"])}, next ${next}`;
    });
    await step("another token → refused, the application not shown", async () => {
      const body = k.t.simulator.compose("application_resume", { applicationId });
      (body["message"] as JsonObject)["resumeToken"] = "RSM-NOT-THIS-ONE";
      const e = await k.send("application_resume", body, { params: { applicationId } });
      const err = k.expectNack(e, (x) => typeof x["code"] === "string");
      expect(!isObj(obj(parse(e.responseBody)["message"])["application"]), "the application was shown for a wrong token");
      return String(err["code"]);
    });
  },

  15: async (k, step) => {
    await step("a servicing type the scheme does not declare (LIEN_MARK) → PARTICIPANT class error", async () => {
      const err = k.expectNack(await k.preview(WORKED_DEPOSIT, { requestType: "LIEN_MARK" }), (e) => e["class"] === "PARTICIPANT");
      return `${String(err["code"])} ${String(err["reason"] ?? "")}`;
    });
  },

  17: async (k, step) => {
    await step("body changed after signing → FD-PROTOCOL-9103", async () => {
      k.expectNack(await k.send("quote_request", k.t.simulator.compose("quote_request"), { fault: faults.tamperAfterSigning() }), "FD-PROTOCOL-9103");
      return "refused";
    });
  },

  18: async (k, step) => {
    await step("an hour past timestamp + ttl → FD-PROTOCOL-9105", async () => {
      k.expectNack(await k.send("quote_request", k.t.simulator.compose("quote_request"), { fault: faults.expiredTtl() }), "FD-PROTOCOL-9105");
      return "refused";
    });
  },

  19: async (k, step) => {
    let applicationId = "";
    let quote: JsonObject = {};
    await step("an application", async () => {
      ({ quote } = await k.quote());
      ({ applicationId } = await k.create(quote));
      return applicationId;
    });
    await step("eligibility_check with no consent → refused with a CONSENT class error; nothing changes", async () => {
      const r = await k.eligibility(applicationId, quote, 1, `CNS-NEVER-${randomUUID().slice(0, 8)}`, "ZZZPZ9999Z");
      expect(k.ofClass(r.error, "CONSENT"), `expected a CONSENT class error, got ${JSON.stringify(r.error ?? r.message?.["eligibility"])}`);
      const app = await k.read(applicationId);
      expect(app["version"] === 1 && !isObj(app["eligibility"]), `version ${String(app["version"])}, eligibility ${JSON.stringify(app["eligibility"])}`);
      return `${String(r.error!["code"])}; still v1`;
    });
    await step("a consent for another purpose → refused the same way", async () => {
      const { consentId, exchange } = await k.grant(applicationId, "DEPOSIT_BOOKING");
      expect(exchange.status === 200, `consent_grant: HTTP ${exchange.status}`);
      const r = await k.eligibility(applicationId, quote, 1, consentId, "ZZZPZ9999Z");
      expect(k.ofClass(r.error, "CONSENT"), `expected a CONSENT class error, got ${JSON.stringify(r.error ?? r.message?.["eligibility"])}`);
      return String(r.error!["code"]);
    });
    await step("with an ELIGIBILITY_CHECK consent naming the issuer → answered", async () => {
      const { consentId } = await k.grant(applicationId, "ELIGIBILITY_CHECK");
      const r = await k.eligibility(applicationId, quote, 1, consentId, "ZZZPZ9999Z");
      expect(!r.error, `refused: ${JSON.stringify(r.error)}`);
      return String(obj(r.message!["eligibility"])["status"]);
    });
  },

  23: async (k, step) => {
    let applicationId = "";
    await step("an application to nominate on", async () => {
      ({ applicationId } = await k.create((await k.quote()).quote));
      return applicationId;
    });
    await step("five nominees → refused by the schema with a fieldPath, nothing recorded", async () => {
      const body = k.t.simulator.compose("nominee_register", { applicationId }, 1);
      const m = body["message"] as JsonObject;
      const one = (m["nominees"] as JsonObject[])[0]!;
      m["nominees"] = [1, 2, 3, 4, 5].map((i) => ({ ...structuredClone(one), partyId: `NOM-${i}`, nomineeAllocationPercent: 20 }));
      const e = await k.send("nominee_register", body, { params: { applicationId }, fault: faults.edit("five nominees", () => {}) });
      // A schema-validating stack refuses it there (maxItems 4); an issuer reports NOMINEE_LIMIT_EXCEEDED. Either way, with a fieldPath.
      const err = k.expectNack(e, (x) => x["code"] === "FD-PROTOCOL-9102" || x["code"] === "FD-PROTOCOL-0013");
      expect(String(err["fieldPath"] ?? "").startsWith("/message/nominees"), `fieldPath ${String(err["fieldPath"])}`);
      const app = await k.read(applicationId);
      expect(app["nomination"] === undefined && app["version"] === 1, "something was recorded");
      return `${String(err["code"])} at ${String(err["fieldPath"])}, application unchanged`;
    });
  },

  28: async (k, step) => {
    await step("a partial withdrawal below the minimum → FD-SERVICING-0007 at /message/amount", async () => {
      const err = k.expectNack(await k.preview(WORKED_DEPOSIT, { requestType: "PARTIAL_WITHDRAWAL", requestedEffectiveDate: "2027-04-06", amount: { amount: "5000.00", currency: "INR", minorUnits: 2 } }), "FD-SERVICING-0007");
      expect(err["fieldPath"] === "/message/amount", `fieldPath ${String(err["fieldPath"])}`);
      return "refused at /message/amount";
    });
  },

  34: async (k, step) => {
    let quote: JsonObject = {};
    let applicationId = "";
    await step("quote and create: QUOTED v1", async () => {
      ({ quote } = await k.quote());
      ({ applicationId } = await k.create(quote));
      return applicationId;
    });
    await step("the quote expires before confirm: the application moves on to QUOTE_EXPIRED", async () => {
      k.t.clock!.advance(46 * 60_000);
      const { message } = await k.guarded("application_confirm", applicationId, k.onApplication("application_confirm", applicationId, quote, 1));
      expect(k.errorOf(message)?.["code"] === "FD-PRODUCT-0007", `got ${String(k.errorOf(message)?.["code"] ?? "no error")}`);
      return `v${String(obj(message["application"])["version"])}`;
    });
    await step("a confirm still decided on version 1 → FD-PROTOCOL-0011 naming the current version", async () => {
      const { message } = await k.guarded("application_confirm", applicationId, k.onApplication("application_confirm", applicationId, quote, 1));
      const err = k.errorOf(message);
      expect(err?.["code"] === "FD-PROTOCOL-0011", `got ${String(err?.["code"] ?? "no error")}`);
      const app = await k.read(applicationId);
      expect(String(err!["reference"]) === String(app["version"]), `error.reference ${String(err!["reference"])}, current version ${String(app["version"])}`);
      return `reference ${String(err!["reference"])} = current version`;
    });
    await step("the app re-reads and re-quotes", async () => {
      const { quote: again } = await k.quote((m) => (m["previousQuoteId"] = quote["quoteId"]!));
      expect(again["previousQuoteId"] === quote["quoteId"], "no previousQuoteId");
      return String(again["quoteId"]);
    });
  },

  35: async (k, step) => {
    let applicationId = "";
    let quote: JsonObject = {};
    let first: Exchange | undefined;
    await step("confirm once", async () => {
      ({ quote } = await k.quote());
      ({ applicationId } = await k.create(quote));
      const r = await k.guarded("application_confirm", applicationId, k.onApplication("application_confirm", applicationId, quote, 1));
      expect(!k.errorOf(r.message), `rejected: ${JSON.stringify(r.message["error"])}`);
      first = r.exchange;
      return "FUNDING_PENDING v2";
    });
    await step("the same signed confirm again → the original answer, one callback, no stale-state error", async () => {
      const again = await request({ method: "POST", url: first!.url, body: first!.requestBody, headers: { "content-type": "application/json", authorization: first!.authorization! }, insecureTls: true });
      expect(again.status === first!.status && again.body === first!.responseBody, `answered differently: HTTP ${again.status} ${again.body.slice(0, 160)}`);
      await sleep(400);
      const callbacks = k.inbound("on_application_confirm", k.replyTo(first!.messageId!));
      expect(callbacks.length === 1, `${callbacks.length} callbacks`);
      expect(!k.errorOf(obj(parse(callbacks[0]!.requestBody)["message"])), "the replay produced a stale-state error");
      const app = await k.read(applicationId);
      expect(app["version"] === 2, `version ${String(app["version"])}`);
      return "original answer, 1 callback, still v2";
    });
  },

  36: async (k, step) => {
    let a: JsonObject = {};
    let b: JsonObject = {};
    let applicationId = "";
    await step("an application on quote A, and a replacement quote B", async () => {
      a = (await k.quote()).quote;
      ({ applicationId } = await k.create(a));
      b = (await k.quote()).quote;
      return `${String(a["quoteId"])}, ${String(b["quoteId"])}`;
    });
    await step("confirm with B's digest → FD-PRODUCT-0011", async () => {
      const body = k.onApplication("application_confirm", applicationId, a, 1);
      (body["message"] as JsonObject)["quoteDigest"] = structuredClone(b["termsDigest"]!);
      const { message } = await k.guarded("application_confirm", applicationId, body);
      expect(k.errorOf(message)?.["code"] === "FD-PRODUCT-0011", `got ${String(k.errorOf(message)?.["code"] ?? "no error")}`);
      return "refused";
    });
    await step("confirm with A's digest, then pay with B's → FD-PRODUCT-0011", async () => {
      const c = await k.guarded("application_confirm", applicationId, k.onApplication("application_confirm", applicationId, a, 1));
      expect(!k.errorOf(c.message), `confirm with A was rejected: ${JSON.stringify(c.message["error"])}`);
      const body = k.onApplication("payment_instruct", applicationId, a, 2);
      (body["message"] as JsonObject)["quoteDigest"] = structuredClone(b["termsDigest"]!);
      const { message } = await k.guarded("payment_instruct", applicationId, body);
      expect(k.errorOf(message)?.["code"] === "FD-PRODUCT-0011", `got ${String(k.errorOf(message)?.["code"] ?? "no error")}`);
      return "refused";
    });
  },

  37: async (k, step) => {
    let applicationId = "";
    let quote: JsonObject = {};
    await step("party_submit accepted", async () => {
      ({ quote } = await k.quote());
      ({ applicationId } = await k.create(quote));
      const { message } = await k.guarded("party_submit", applicationId, k.onApplication("party_submit", applicationId, quote, 1));
      expect(!k.errorOf(message), `rejected: ${JSON.stringify(message["error"])}`);
      return "v2";
    });
    await step("a different PAN → FD-PROTOCOL-0012 with a fieldPath; the established value stands", async () => {
      const body = k.onApplication("party_submit", applicationId, quote, 2);
      const ids = obj(((body["message"] as JsonObject)["parties"] as JsonObject[])[0])["identifiers"] as JsonObject[];
      ids[0]!["value"] = "ZZZPZ9999Z";
      const { message } = await k.guarded("party_submit", applicationId, body);
      const err = k.errorOf(message);
      expect(err?.["code"] === "FD-PROTOCOL-0012", `got ${String(err?.["code"] ?? "no error")}`);
      expect(err!["fieldPath"] === "/message/parties/0/identifiers/0/value", `fieldPath ${String(err!["fieldPath"])}`);
      const app = await k.read(applicationId);
      const shown = String(obj((obj((app["parties"] as JsonObject[])[0])["identifiers"] as JsonObject[])[0])["maskedValue"]);
      expect(shown.endsWith("234K") && app["version"] === 2, `the PAN shown is ${shown}, version ${String(app["version"])}`);
      return `${String(err!["fieldPath"])}; PAN still …234K`;
    });
  },

  39: async (k, step) => {
    let applicationId = "";
    await step("an application", async () => {
      ({ applicationId } = await k.create((await k.quote()).quote));
      return applicationId;
    });
    await step("party_submit carrying a NOMINEE party → refused by the schema", async () => {
      const body = k.t.simulator.compose("party_submit", { applicationId }, 1);
      obj(((body["message"] as JsonObject)["parties"] as JsonObject[])[0])["role"] = "NOMINEE";
      const err = k.expectNack(await k.send("party_submit", body, { params: { applicationId }, fault: faults.edit("NOMINEE party on party_submit", () => {}) }), "FD-PROTOCOL-9102");
      return `FD-PROTOCOL-9102 at ${String(err["fieldPath"])}`;
    });
  },

  45: async (k, step) => {
    for (const type of ["NOMINEE_UPDATE", "DOCUMENT_REQUEST"]) {
      await step(`${type} preview → previewApplicable: false, no figures`, async () => {
        const e = await k.preview(WORKED_DEPOSIT, { requestType: type });
        expect(e.status === 200 && !isObj(parse(e.responseBody)["error"]), `HTTP ${e.status} ${e.responseBody.slice(0, 160)}`);
        const m = obj(parse(e.responseBody)["message"]);
        expect(m["previewApplicable"] === false && m["closurePreview"] === undefined, JSON.stringify(m).slice(0, 160));
        return "not applicable";
      });
    }
  },

  47: async (k, step) => {
    await step("quote.request instead of quote_request → PROTOCOL class error", async () => {
      const err = k.expectNack(await k.send("quote_request", k.t.simulator.compose("quote_request"), { fault: faults.dottedAction() }), (e) => e["class"] === "PROTOCOL");
      return String(err["code"]);
    });
  },

  48: async (k, step) => {
    await step("context.version 0.1.4-draft → refused", async () => {
      const err = k.expectNack(await k.send("quote_request", k.t.simulator.compose("quote_request"), { fault: faults.version("0.1.4-draft") }), (e) => e["class"] === "PROTOCOL");
      return String(err["code"]);
    });
    await step("context.version 0.1.4 → accepted", async () => {
      await k.quote();
      return "quote answered";
    });
  },

  49: async (k, step) => {
    for (const field of ["bap_uri", "bpp_uri"] as const) {
      await step(`http:// in ${field} → refused`, async () => {
        const err = k.expectNack(await k.send("quote_request", k.t.simulator.compose("quote_request"), { fault: faults.httpUri(field) }), (e) => e["class"] === "PROTOCOL");
        return String(err["code"]);
      });
    }
  },

  50: async (k, step) => {
    await step("quote_request with bpp_id and bpp_uri left out → refused", async () => {
      const err = k.expectNack(await k.send("quote_request", k.t.simulator.compose("quote_request"), { fault: faults.dropContext("bpp_id", "bpp_uri") }), (e) => e["class"] === "PROTOCOL");
      return String(err["code"]);
    });
    await step("bpp_id without bpp_uri → refused", async () => {
      const err = k.expectNack(await k.send("quote_request", k.t.simulator.compose("quote_request"), { fault: faults.dropContext("bpp_uri") }), (e) => e["class"] === "PROTOCOL");
      return String(err["code"]);
    });
    await step("discovery_schemes_query with both left out → accepted as a broadcast", async () => {
      const e = await k.send("discovery_schemes_query", k.t.simulator.compose("discovery_schemes_query"), { to: k.t.index, fault: faults.dropContext("bpp_id", "bpp_uri") });
      expect(e.status === 200 && !isObj(parse(e.responseBody)["error"]), `HTTP ${e.status} ${e.responseBody.slice(0, 160)}`);
      return "answered";
    });
  },

  51: async (k, step) => {
    let applicationId = "";
    let quote: JsonObject = {};
    await step("an application", async () => {
      ({ quote } = await k.quote());
      ({ applicationId } = await k.create(quote));
      return applicationId;
    });
    await step("POST …/confirm carrying application_cancel → FD-PROTOCOL-9104, nothing changes", async () => {
      const e = await k.send("application_confirm", k.onApplication("application_confirm", applicationId, quote, 1), { params: { applicationId }, fault: faults.actionNot("application_cancel") });
      k.expectNack(e, "FD-PROTOCOL-9104");
      const app = await k.read(applicationId);
      expect(app["state"] === "QUOTED" && app["version"] === 1, `${String(app["state"])} v${String(app["version"])}`);
      return "refused, still QUOTED v1";
    });
  },

  52: async (k, step) => {
    let applicationId = "";
    let deposit: JsonObject = {};
    await step("book a deposit through the workbench's investor app", async () => {
      ({ applicationId, deposit } = await k.book());
      return String(deposit["depositId"]);
    });
    await step("another investor app reads the application, the deposit and its accrual → refused, never shown", async () => {
      const other = k.stranger("INVESTOR_APP");
      const base = k.t.issuer.uri.replace(/\/+$/, "");
      for (const path of [`/applications/${applicationId}`, `/deposits/${String(deposit["depositId"])}`, `/deposits/${String(deposit["depositId"])}/accrued-interest?asOf=${String(deposit["valueDate"])}`]) {
        const r = await other.get(base + path);
        const body = parse(r.body);
        expect(r.status === 200 && obj(body["error"])["code"] === "FD-PARTICIPANT-9102", `${path}: HTTP ${r.status} ${r.body.slice(0, 160)}`);
        const m = obj(body["message"]);
        expect(m["application"] === undefined && m["deposit"] === undefined && m["accruedGross"] === undefined, `${path} disclosed the object`);
      }
      return "3 reads refused with FD-PARTICIPANT-9102";
    });
  },

  53: async (k, step) => {
    await step("application_create accepted → HTTP 202, ACK, context echoed exactly, no fdEnvelope, no business data", async () => {
      const { quote } = await k.quote();
      const { exchange } = await k.create(quote);
      const ack = parse(exchange.responseBody);
      expect(exchange.status === 202, `HTTP ${exchange.status}`);
      expect(JSON.stringify(Object.keys(ack).sort()) === JSON.stringify(["context", "message"]), `keys ${Object.keys(ack).join(", ")}`);
      expect(JSON.stringify(ack["message"]) === JSON.stringify({ ack: { status: "ACK" } }), `message ${JSON.stringify(ack["message"])}`);
      expect(JSON.stringify(ack["context"]) === JSON.stringify(parse(exchange.requestBody)["context"]), "the context is not the one received");
      return "ACK, context echoed";
    });
  },

  54: async (k, step) => {
    await step("a preview below the minimum → HTTP 200 with a NACK carrying the FD Error", async () => {
      const e = await k.preview(WORKED_DEPOSIT, { requestType: "PARTIAL_WITHDRAWAL", requestedEffectiveDate: "2027-04-06", amount: { amount: "5000.00", currency: "INR", minorUnits: 2 } });
      const err = k.expectNack(e, "FD-SERVICING-0007");
      expect(err["class"] === "SERVICING" && typeof err["message"] === "string", `error ${JSON.stringify(err).slice(0, 160)}`);
      return "HTTP 200 NACK, SERVICING class";
    });
  },

  56: async (k, step) => {
    await step("an issuer sends grievance_update → refused", async () => {
      const issuer = k.stranger("DEPOSIT_ISSUER");
      const template = (await k.quote()).exchange;
      const body = k.t.simulator.compose("grievance_update");
      body["context"] = { ...obj(parse(template.requestBody)["context"]), action: "grievance_update" };
      obj(body["fdEnvelope"])["originatorRole"] = "DEPOSIT_ISSUER";
      const grievanceId = String(obj(obj(body["fdEnvelope"])["correlation"])["grievanceId"] ?? "GRV-1");
      const r = await issuer.post(`${k.t.issuer.uri.replace(/\/+$/, "")}/grievances/${encodeURIComponent(grievanceId)}/update`, body);
      const err = obj(parse(r.body)["error"]);
      expect(r.status === 200 && obj(obj(parse(r.body)["message"])["ack"])["status"] === "NACK", `HTTP ${r.status} ${r.body.slice(0, 160)}`);
      expect(err["class"] === "PROTOCOL" || err["class"] === "PARTICIPANT", `class ${String(err["class"])}`);
      return `${String(err["code"])} ${String(err["message"] ?? "").slice(0, 80)}`;
    });
  },

  58: async (k, step) => {
    await step("sla_escalation → delivered to the issuer's subscriber_url and receipted", async () => {
      const e = await k.send("sla_escalation", k.t.simulator.compose("sla_escalation"));
      expect(e.url.startsWith(k.t.issuer.uri), `sent to ${e.url}`);
      expect(e.status === 200 && obj(obj(parse(e.responseBody)["message"])["ack"])["status"] === "ACK", `HTTP ${e.status} ${e.responseBody.slice(0, 160)}`);
      return "ACK";
    });
  },

  60: async (k, step) => {
    await step("a body over 8 MiB → FD-PROTOCOL-9110", async () => {
      k.expectNack(await k.send("quote_request", k.t.simulator.compose("quote_request"), { fault: faults.oversize() }), "FD-PROTOCOL-9110");
      return "refused";
    });
  },
};

/** Scenario 46, judged over everything the run exchanged with the issuer. */
function registeredCodes(k: Kit): StepResult {
  const seen: string[] = [];
  const wrong: string[] = [];
  const check = (err: JsonObject, where: string) => {
    if (!isObj(err) || typeof err["code"] !== "string") return;
    const code = err["code"] as string;
    seen.push(code);
    const c = k.t.codes.get(code);
    if (!c) wrong.push(`${code} (${where}) is not catalogued`);
    else if (c.class !== err["class"]) wrong.push(`${code} (${where}) has class ${String(err["class"])}, catalogued ${c.class}`);
    else if (c.reason && err["reason"] !== undefined && err["reason"] !== c.reason) wrong.push(`${code} (${where}) has reason ${String(err["reason"])}, catalogued ${c.reason}`);
  };
  for (const x of k.t.evidence.since(k.since)) {
    if (x.direction === "out" && x.url.startsWith(k.t.issuer.uri)) check(obj(parse(x.responseBody)["error"]), x.action ?? "?");
    if (x.direction === "in") check(obj(obj(parse(x.requestBody)["message"])["error"]), x.action ?? "?");
  }
  const distinct = [...new Set(seen)];
  return wrong.length === 0 && distinct.length > 0
    ? { name: "every code the issuer returned is catalogued, with its class and reason", ok: true, detail: `${seen.length} rejections, ${distinct.length} codes: ${distinct.sort().join(", ")}` }
    : { name: "every code the issuer returned is catalogued, with its class and reason", ok: false, detail: distinct.length === 0 ? "no rejection was seen to judge" : wrong.slice(0, 5).join("; ") };
}

/** Runs `numbers` (default: every scenario the runner can play) and returns a result per catalogue entry asked for. */
export async function runScenarios(target: RunTarget, numbers?: number[]): Promise<ScenarioResult[]> {
  const catalogue = loadCatalogue();
  const wanted = numbers ? catalogue.filter((s) => numbers.includes(s.number)) : catalogue;
  const kit = new Kit(target, target.evidence.since(0).length > 0 ? target.evidence.since(0).at(-1)!.seq : 0);
  const results: ScenarioResult[] = [];
  const base = (s: ScenarioInfo) => ({ number: s.number, section: s.section, text: s.text, coverage: s.coverage, note: s.note });

  for (const s of wanted) {
    if (s.number === 46) continue; // judged last, over the whole run
    const play = SCENARIOS[s.number];
    if (!play) {
      results.push({ ...base(s), outcome: "skipped", reason: s.coverage === "out-of-scope" ? "needs the ONDC gateway" : s.coverage === "investor-app" ? "needs a person to confirm the investor app's behaviour" : "not modelled yet", steps: [] });
      continue;
    }
    if (s.needsKnownPan && !target.knownPan) {
      results.push({ ...base(s), outcome: "skipped", reason: "needs a PAN the issuer under test holds a relationship for (knownPan)", steps: [] });
      continue;
    }
    if (s.needsClock && !target.clock) {
      results.push({ ...base(s), outcome: "skipped", reason: "moves the business clock: runs only against the playground's own issuer", steps: [] });
      continue;
    }
    const steps: StepResult[] = [];
    const step: Step = async (name, fn) => {
      try {
        steps.push({ name, ok: true, detail: await fn() });
      } catch (e) {
        steps.push({ name, ok: false, detail: (e as Error).message });
        throw e;
      }
    };
    try {
      await play(kit, step);
      results.push({ ...base(s), outcome: "pass", steps });
    } catch {
      results.push({ ...base(s), outcome: "fail", steps });
    } finally {
      if (s.needsClock) target.clock?.reset();
    }
  }

  const s46 = catalogue.find((s) => s.number === 46)!;
  if (wanted.includes(s46)) {
    const r = registeredCodes(kit);
    results.push({ ...base(s46), outcome: r.ok ? "pass" : "fail", steps: [r] });
  }
  return results.sort((a, b) => a.number - b.number);
}

/** The scenario numbers the runner can play. */
export const playable = (): number[] => [...Object.keys(SCENARIOS).map(Number), 46].sort((a, b) => a - b);

/**
 * The coverage journey (sweep): the workbench, as investor app, sends every request an issuer
 * must answer in `groups`, each in a state where the spec lets it be accepted, so the run
 * exercises the actions no scenario reaches. A step that fails is recorded and the sweep goes on:
 * what it shows is coverage, and the judge decides what each answer means.
 */
export async function runSweep(target: RunTarget, opts: { groups: string[]; etb: boolean; pan?: string }): Promise<StepResult[]> {
  const k = new Kit(target, target.evidence.since(0).at(-1)?.seq ?? 0);
  const steps: StepResult[] = [];
  const has = (g: string) => opts.groups.includes(g);
  const step = async (name: string, fn: () => Promise<string>) => {
    try {
      steps.push({ name, ok: true, detail: await fn() });
    } catch (e) {
      steps.push({ name, ok: false, detail: (e as Error).message });
    }
  };
  const ok = (e: Exchange, what: string, status = 200) => {
    const err = obj(parse(e.responseBody)["error"]);
    expect(!isObj(parse(e.responseBody)["error"]), `${what}: refused with ${String(err["code"])} ${String(err["message"] ?? "")}${err["fieldPath"] ? ` at ${String(err["fieldPath"])}` : ""}`);
    expect(e.status === status, `${what}: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
    return obj(parse(e.responseBody)["message"]);
  };
  const pan = opts.pan ?? "ZZZPZ9999Z";
  const me = target.edge.identity("INVESTOR_APP").subscriberId;

  let quote: JsonObject = {};
  let applicationId = "";
  let version = 1;
  let token = "";
  let depositId = "";
  let deposit: JsonObject = {};
  const consents: Record<string, string> = {};
  if (has("BOOKING")) {
    await step("quote_request, quote_read", async () => {
      ({ quote } = await k.quote());
      ok(await k.send("quote_read", {}, { params: { quoteId: String(quote["quoteId"]) } }), "quote_read");
      return String(quote["quoteId"]);
    });
    await step("consent_grant: ELIGIBILITY_CHECK, KYC, DEPOSIT_BOOKING, SERVICING", async () => {
      for (const purpose of ["ELIGIBILITY_CHECK", "KYC", "DEPOSIT_BOOKING", "SERVICING"]) {
        const g = await k.grant(`APP-SW-${randomUUID().slice(0, 8)}`, purpose);
        ok(g.exchange, `consent_grant ${purpose}`);
        consents[purpose] = g.consentId;
      }
      return Object.values(consents).join(", ");
    });
    await step("application_create, application_read, application_resume", async () => {
      const c = await k.create(quote);
      applicationId = c.applicationId;
      expect(!k.errorOf(c.message), `create: ${JSON.stringify(c.message["error"])}`);
      token = String(obj(c.message["application"])["resumeToken"] ?? "");
      await k.read(applicationId);
      const body = k.t.simulator.compose("application_resume", { applicationId });
      (body["message"] as JsonObject)["resumeToken"] = token;
      ok(await k.send("application_resume", body, { params: { applicationId } }), "application_resume");
      return applicationId;
    });
    const guardedStep = async (action: string, change: (m: JsonObject) => void = () => {}) =>
      step(action, async () => {
        const body = k.onApplication(action, applicationId, quote, version);
        change(body["message"] as JsonObject);
        const { message } = await k.guarded(action, applicationId, body);
        const v = Number(obj(message["application"])["version"]);
        if (!k.errorOf(message) && Number.isFinite(v)) version = v;
        return k.errorOf(message) ? `answered with ${String(k.errorOf(message)!["code"])}` : `v${version}`;
      });
    if (opts.etb) {
      await guardedStep("eligibility_check", (m) => Object.assign(m, { consentId: consents["ELIGIBILITY_CHECK"], identifiers: [{ type: "PAN", value: pan }] }));
    }
    for (const action of ["party_submit", "kyc_initiate", "kyc_assertion_submit", "account_link", "nominee_register"]) await guardedStep(action);
    await step("kyc_status_read", async () => {
      const body = k.t.simulator.compose("kyc_status_read");
      Object.assign(body["message"] as JsonObject, { consentId: consents["KYC"], identifiers: [{ type: "PAN", value: pan }] });
      ok(await k.send("kyc_status_read", body, { params: { issuerSubscriberId: target.issuer.subscriberId } }), "kyc_status_read");
      return "answered";
    });
    await guardedStep("application_confirm");
    await guardedStep("payment_instruct");
    await step("payment_read, then the deposit is booked", async () => {
      ok(await k.send("payment_read", {}, { params: { applicationId } }), "payment_read");
      const booked = await k.awaitOne("on_deposit_booked", k.forApplication(applicationId));
      deposit = obj(booked["deposit"]);
      depositId = String(deposit["depositId"]);
      version = Number(obj(booked["application"])["version"]) || version;
      return depositId;
    });
    await guardedStep("payment_report", (m) => {
      m["paymentInstructionId"] = "PAY-SW-REPORT";
    });
    await step("application_cancel on a second application", async () => {
      const c = await k.create(quote);
      const { message } = await k.guarded("application_cancel", c.applicationId, k.onApplication("application_cancel", c.applicationId, quote, 1));
      return k.errorOf(message) ? `answered with ${String(k.errorOf(message)!["code"])}` : String(obj(message["application"])["state"]);
    });
  }

  if (has("SERVICING") && depositId) {
    for (const action of ["deposit_read", "deposit_accrual_read", "deposit_events_read"]) {
      await step(action, async () => {
        ok(await k.send(action, {}, { params: { depositId } }), action);
        return depositId;
      });
    }
    await step("portfolio_query under a SERVICING consent", async () => {
      const body = k.t.simulator.compose("portfolio_query");
      Object.assign(body["message"] as JsonObject, { consentId: consents["SERVICING"], identifiers: [{ type: "PAN", value: pan }] });
      const m = ok(await k.send("portfolio_query", body), "portfolio_query");
      return `${String(m["totalCount"])} deposits`;
    });
    await step("servicing_request_preview", async () => {
      // Halfway through the deposit's life: a premature withdrawal is before maturity.
      const from = Date.parse(`${String(deposit["valueDate"])}T00:00:00Z`);
      const to = Date.parse(`${String(deposit["maturityDate"])}T00:00:00Z`);
      expect(Number.isFinite(from) && Number.isFinite(to) && to > from, `the booked deposit's valueDate ${String(deposit["valueDate"])} and maturityDate ${String(deposit["maturityDate"])}`);
      const date = new Date(from + Math.floor((to - from) / 86_400_000 / 2) * 86_400_000).toISOString().slice(0, 10);
      ok(await k.preview(depositId, { requestType: "PREMATURE_FULL_WITHDRAWAL", requestedEffectiveDate: date }), "servicing_request_preview");
      return `previewed at ${date}`;
    });
    let servicingRequestId = "";
    await step("servicing_request_create, servicing_request_read", async () => {
      const body = k.t.simulator.compose("servicing_request_create", { depositId });
      const req = obj((body["message"] as JsonObject)["servicingRequest"]);
      servicingRequestId = `SRQ-SW-${randomUUID().slice(0, 8).toUpperCase()}`;
      Object.assign(req, { depositId, servicingRequestId });
      const e = await k.send("servicing_request_create", body, { params: { depositId } });
      expect(e.status === 202, `servicing_request_create: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
      await k.awaitOne("on_servicing_request", k.replyTo(e.messageId!));
      ok(await k.send("servicing_request_read", {}, { params: { servicingRequestId } }), "servicing_request_read");
      return servicingRequestId;
    });
  }

  if (has("DOCUMENTS") && depositId) {
    await step("document_list, document_read", async () => {
      const m = ok(await k.send("document_list", {}, { params: { depositId } }), "document_list");
      const docs = Array.isArray(m["documents"]) ? (m["documents"] as JsonObject[]) : [];
      expect(docs.length > 0, "the deposit has no documents to read");
      ok(await k.send("document_read", {}, { params: { documentId: String(docs[0]!["documentId"]) } }), "document_read");
      return `${docs.length} documents`;
    });
  }

  if (has("BOOKING") && consents["DEPOSIT_BOOKING"]) {
    await step("consent_withdraw", async () => {
      const id = consents["DEPOSIT_BOOKING"]!;
      const e = await k.send("consent_withdraw", k.t.simulator.compose("consent_withdraw", { consentId: id }), { params: { consentId: id } });
      expect(e.status === 202, `consent_withdraw: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
      await k.awaitOne("on_consent_withdraw", k.replyTo(e.messageId!));
      return id;
    });
  }

  if (has("GRIEVANCE") && (depositId || applicationId)) {
    const grievanceId = `GRV-SW-${randomUUID().slice(0, 8).toUpperCase()}`;
    await step("grievance_raise, grievance_read, grievance_update", async () => {
      const body = k.t.simulator.compose("grievance_raise");
      Object.assign(obj((body["message"] as JsonObject)["grievance"]), { grievanceId, raisedAgainst: target.issuer.subscriberId, raisedBy: me, subjectType: depositId ? "DEPOSIT" : "APPLICATION", subjectRef: depositId || applicationId });
      const e = await k.send("grievance_raise", body);
      expect(e.status === 202, `grievance_raise: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
      await k.awaitOne("on_grievance_raise", k.replyTo(e.messageId!));
      ok(await k.send("grievance_read", {}, { params: { grievanceId } }), "grievance_read");
      const u = await k.send("grievance_update", k.t.simulator.compose("grievance_update", { grievanceId }), { params: { grievanceId } });
      expect(u.status === 202, `grievance_update: HTTP ${u.status} ${u.responseBody.slice(0, 200)}`);
      await k.awaitOne("on_grievance_update", k.replyTo(u.messageId!));
      return grievanceId;
    });
    await step("sla_escalation", async () => {
      const body = k.t.simulator.compose("sla_escalation");
      Object.assign(body["message"] as JsonObject, { subjectType: "GRIEVANCE", subjectRef: grievanceId });
      ok(await k.send("sla_escalation", body), "sla_escalation");
      return "receipted";
    });
  }
  return steps;
}
