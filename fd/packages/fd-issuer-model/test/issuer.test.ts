/**
 * The workbench issuer (IssuerModel), driven directly with a fixed clock: pricing, each guard on
 * application_create and on the version-guarded actions, and booking. A guard that refuses must
 * leave the application exactly as it was, except for the quote-expiry transition the spec makes.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { Identity, InboundMessage, InboundOutcome, JsonObject, OutboundPlan } from "@ondc-fd/fd-transport";
import { termsDigest } from "@ondc-fd/fd-calculations";
import { ErrorCodes, loadErrorCatalogue } from "@ondc-fd/fd-errors";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { FdValidator, loadSchemaBundle } from "@ondc-fd/fd-schemas";
import { loadTemplates } from "@ondc-fd/fd-templates";
import { generateKeyPair, verifyBytes } from "@ondc-fd/fd-signing";
import { IssuerModel, loadRateCard, Simulator } from "../src/index.ts";

const routes = loadRouteTable();
const templates = loadTemplates();
const codes = new ErrorCodes(loadErrorCatalogue());
const validator = new FdValidator(loadSchemaBundle());
const sim = new Simulator({ templates, routes });
const keys = generateKeyPair();
const identity: Identity = { role: "DEPOSIT_ISSUER", subscriberId: "issuer.test.local", uniqueKeyId: "k1", ...keys, uri: "https://issuer.test.local/fd/v0.1/issuer" };

/** The spec's worked journey: the quote is made at 10:00 IST on 17 September 2026. */
const QUOTE_DAY = Date.parse("2026-09-17T10:00:00.000+05:30");
let clock = QUOTE_DAY;
let issuer: IssuerModel;

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);

function message(action: string, body: JsonObject | null, params: Record<string, string> = {}, query: Record<string, string> = {}): InboundMessage {
  const route = routes.routes.find((r) => r.action === action);
  if (!route) throw new Error(`no route ${action}`);
  return { receiver: identity, route, params, query, body, signer: { subscriberId: "investor.test.local", uniqueKeyId: "k1", record: {} as never } };
}

const outcome = (o: InboundOutcome | undefined) => {
  assert.ok(o, "the issuer fell back to templates");
  return o;
};
/** The single callback of an ASYNC outcome (its message), and the plans themselves. */
function callbacks(o: InboundOutcome | undefined): { plans: OutboundPlan[]; first: JsonObject } {
  const out = outcome(o);
  assert.equal(out.kind, "async", JSON.stringify(out).slice(0, 300));
  const plans = (out as { followUps?: OutboundPlan[] }).followUps ?? [];
  assert.ok(plans.length > 0, "no callback");
  return { plans, first: plans[0]!.body["message"] as JsonObject };
}
const errorOf = (m: JsonObject) => (isObj(m["error"]) ? (m["error"] as JsonObject) : undefined);

function quote(over: (m: JsonObject) => void = () => {}): InboundOutcome {
  const body = sim.compose("quote_request");
  over(body["message"] as JsonObject);
  return issuer.quote(message("quote_request", body));
}
function quoted(): JsonObject {
  const o = outcome(quote());
  assert.equal(o.kind, "sync");
  return ((o as { body: JsonObject }).body["message"] as JsonObject)["quote"] as JsonObject;
}

let appSeq = 0;
function create(q: JsonObject, applicationId = `APP-T-${++appSeq}`, over: (a: JsonObject) => void = () => {}) {
  const body = sim.compose("application_create", { applicationId, quoteId: String(q["quoteId"]) });
  over((body["message"] as JsonObject)["application"] as JsonObject);
  return { applicationId, result: callbacks(issuer.create(message("application_create", body))) };
}

function act(action: string, applicationId: string, q: JsonObject, version: number, over: (m: JsonObject) => void = () => {}) {
  const body = sim.compose(action, { applicationId, quoteId: String(q["quoteId"]) }, version);
  const m = body["message"] as JsonObject;
  if ("quoteId" in m) m["quoteId"] = q["quoteId"]!;
  if ("quoteDigest" in m || action === "application_confirm") m["quoteDigest"] = structuredClone(q["termsDigest"] as JsonObject);
  if (isObj(m["paymentInstruction"])) (m["paymentInstruction"] as JsonObject)["applicationId"] = applicationId;
  over(m);
  return issuer.handle(message(action, body, { applicationId }));
}

function read(applicationId: string): JsonObject {
  const o = outcome(issuer.read(message("application_read", null, { applicationId })));
  return ((o as { body: JsonObject }).body["message"] as JsonObject)["application"] as JsonObject;
}

beforeEach(() => {
  clock = QUOTE_DAY;
  issuer = new IssuerModel({ templates, codes, identity, now: () => new Date(clock), callbackDelayMs: 0, realisationDelayMs: 0 });
});

describe("the rate card", () => {
  it("validates against the spec's RateCard, with every bucket's effectiveYield computed", () => {
    const card = loadRateCard();
    const r = validator.validateAt("/$defs/RateCard", card);
    assert.ok(r.valid, JSON.stringify(r.errors?.slice(0, 3)));
    for (const b of card["buckets"] as JsonObject[]) assert.match(String((b["effectiveYield"] as JsonObject)["value"]), /^\d+\.\d{2}$/);
  });
});

describe("quote_request", () => {
  it("prices the spec's worked quote exactly on the spec's quote day", () => {
    const q = quoted();
    assert.equal((q["interestRate"] as JsonObject)["value"], "8.00");
    assert.equal(q["projectedMaturityDate"], "2027-09-18", "P-1: the value date is the day after the quote");
    assert.equal((q["projectedMaturityAmount"] as JsonObject)["amount"], "541216.04");
  });

  it("digests and signs the quote: the digest recomputes and the signature verifies over its bytes (P-5)", () => {
    const q = quoted();
    const digest = q["termsDigest"] as JsonObject;
    assert.equal(termsDigest(q).value, digest["value"]);
    assert.ok(verifyBytes(Buffer.from(String(digest["value"]), "base64"), String(q["signature"]), keys.publicKey));
    assert.equal(q["signatureKeyId"], "issuer.test.local|k1|ed25519");
  });

  it("is valid for 45 minutes (P-2)", () => {
    const q = quoted();
    assert.equal(Date.parse(String(q["validTill"])) - Date.parse(String(q["validFrom"])), 45 * 60_000);
  });

  it("refuses another issuer's scheme, an amount outside the bounds, and a tenure the scheme lacks", () => {
    const nack = (o: InboundOutcome) => (o.kind === "nack" ? `${o.code} ${o.fieldPath}` : o.kind);
    assert.equal(nack(quote((m) => (m["schemeId"] = "SCH-OTHER"))), "FD-PRODUCT-9003 /message/schemeId");
    assert.equal(nack(quote((m) => ((m["depositTerms"] as JsonObject)["principal"] = { amount: "1.00", currency: "INR", minorUnits: 2 }))), "FD-PRODUCT-9001 /message/depositTerms/principal/amount");
    assert.equal(nack(quote((m) => ((m["depositTerms"] as JsonObject)["tenure"] = { duration: 17, unit: "DAY" }))), "FD-PRODUCT-9002 /message/depositTerms/tenure");
  });
});

describe("application_create", () => {
  it("accepts an application on a known, live quote: QUOTED, version 1, the quote's digest", () => {
    const q = quoted();
    const { result } = create(q);
    const app = result.first["application"] as JsonObject;
    assert.equal(errorOf(result.first), undefined);
    assert.equal(app["state"], "QUOTED");
    assert.equal(app["version"], 1);
    assert.deepEqual(app["quoteDigest"], q["termsDigest"]);
  });

  it("rejects an unknown quote with FD-PRODUCT-0007", () => {
    const { result } = create({ quoteId: "QT-NOBODY" });
    assert.equal(errorOf(result.first)?.["code"], "FD-PRODUCT-0007");
    assert.equal((result.first["application"] as JsonObject)["state"], "REJECTED");
  });

  it("rejects a quote past validTill with FD-PRODUCT-0007", () => {
    const q = quoted();
    clock += 46 * 60_000;
    assert.equal(errorOf(create(q).result.first)?.["code"], "FD-PRODUCT-0007");
  });

  it("rejects terms that differ from the quote's (FD-IDN-06) with FD-PROTOCOL-0012 at the field", () => {
    const { result } = create(quoted(), undefined, (a) => ((a["depositTerms"] as JsonObject)["principal"] = { amount: "600000.00", currency: "INR", minorUnits: 2 }));
    assert.equal(errorOf(result.first)?.["code"], "FD-PROTOCOL-0012");
    assert.equal(errorOf(result.first)?.["fieldPath"], "/message/application/depositTerms/principal/amount");
  });

  it("answers a repeat with the same content with the same application, and refuses different content", () => {
    const q = quoted();
    const { applicationId } = create(q);
    const again = create(q, applicationId).result.first;
    assert.equal(errorOf(again), undefined);
    assert.equal((again["application"] as JsonObject)["version"], 1);
    const other = quoted();
    assert.equal(errorOf(create(other, applicationId).result.first)?.["code"], "FD-PROTOCOL-9001");
  });
});

describe("the version guard", () => {
  let q: JsonObject;
  let id: string;
  beforeEach(() => {
    q = quoted();
    id = create(q).applicationId;
  });

  it("refuses a request decided against another version with FD-PROTOCOL-0011, and changes nothing", () => {
    const before = read(id);
    for (const stale of [0, 2]) {
      const { first } = callbacks(act("application_confirm", id, q, stale));
      assert.equal(errorOf(first)?.["code"], "FD-PROTOCOL-0011");
      assert.equal(errorOf(first)?.["fieldPath"], "/fdEnvelope/correlation/applicationVersion");
    }
    assert.deepEqual(read(id), before);
  });

  it("refuses a quoteDigest that is not the quote's with FD-PRODUCT-0011, and changes nothing", () => {
    const before = read(id);
    const { first } = callbacks(act("application_confirm", id, q, 1, (m) => (m["quoteDigest"] = { algorithm: "BLAKE2B-512-JCS", value: Buffer.alloc(64).toString("base64") })));
    assert.equal(errorOf(first)?.["code"], "FD-PRODUCT-0011");
    assert.deepEqual(read(id), before);
  });

  it("checks the version before the digest", () => {
    const { first } = callbacks(act("application_confirm", id, q, 5, (m) => (m["quoteDigest"] = { algorithm: "BLAKE2B-512-JCS", value: "x" })));
    assert.equal(errorOf(first)?.["code"], "FD-PROTOCOL-0011");
  });

  it("refuses a confirm citing another quote, or other terms, with FD-PROTOCOL-0012", () => {
    assert.equal(errorOf(callbacks(act("application_confirm", id, q, 1, (m) => (m["quoteId"] = "QT-OTHER"))).first)?.["fieldPath"], "/message/quoteId");
    const terms = callbacks(act("application_confirm", id, q, 1, (m) => ((m["depositTerms"] as JsonObject)["payoutFrequency"] = "QUARTERLY"))).first;
    assert.equal(errorOf(terms)?.["code"], "FD-PROTOCOL-0012");
    assert.equal(read(id)["version"], 1);
  });

  it("a confirm after the quote expired moves the application to QUOTE_EXPIRED", () => {
    clock += 46 * 60_000;
    const { first } = callbacks(act("application_confirm", id, q, 1));
    assert.equal(errorOf(first)?.["code"], "FD-PRODUCT-0007");
    assert.equal(read(id)["state"], "QUOTE_EXPIRED");
    assert.equal(read(id)["version"], 2);
  });

  it("refuses a different value for an identifier already established (FD-IDN-06), at its fieldPath", () => {
    const first = callbacks(act("party_submit", id, q, 1)).first;
    assert.equal(errorOf(first), undefined);
    assert.equal(read(id)["version"], 2);
    const second = callbacks(
      act("party_submit", id, q, 2, (m) => (((m["parties"] as JsonObject[])[0]!["identifiers"] as JsonObject[])[0]!["value"] = "ZZZPZ9999Z")),
    ).first;
    assert.equal(errorOf(second)?.["code"], "FD-PROTOCOL-0012");
    assert.equal(errorOf(second)?.["fieldPath"], "/message/parties/0/identifiers/0/value");
    assert.equal(read(id)["version"], 2);
  });

  it("masks identifiers in the application it shows", () => {
    callbacks(act("party_submit", id, q, 1));
    const shown = ((read(id)["parties"] as JsonObject[])[0]!["identifiers"] as JsonObject[])[0]!;
    assert.deepEqual(shown, { type: "PAN", maskedValue: "XXXXXX234K" });
  });

  it("refuses a payment that is not the quoted principal with FD-PROTOCOL-0012", () => {
    callbacks(act("application_confirm", id, q, 1));
    const { first } = callbacks(act("payment_instruct", id, q, 2, (m) => ((m["paymentInstruction"] as JsonObject)["amount"] = { amount: "499999.00", currency: "INR", minorUnits: 2 })));
    assert.equal(errorOf(first)?.["code"], "FD-PROTOCOL-0012");
    assert.equal(read(id)["state"], "FUNDING_PENDING");
  });

  it("books the deposit after payment, at the quoted maturity amount, and then refuses further changes", () => {
    assert.equal((callbacks(act("application_confirm", id, q, 1)).first["application"] as JsonObject)["state"], "FUNDING_PENDING");
    const { plans } = callbacks(act("payment_instruct", id, q, 2));
    assert.deepEqual(plans.map((p) => p.action), ["on_payment_instruct", "on_payment_status", "on_deposit_booked"]);
    const status = plans[1]!.body["message"] as JsonObject;
    assert.equal((status["paymentInstruction"] as JsonObject)["state"], "REALISED");
    const booked = plans[2]!.body["message"] as JsonObject;
    const deposit = booked["deposit"] as JsonObject;
    assert.deepEqual(deposit["maturityAmount"], q["projectedMaturityAmount"], "the binding guarantee");
    assert.equal(deposit["valueDate"], "2026-09-18");
    assert.equal((booked["application"] as JsonObject)["state"], "BOOKED");
    const after = read(id);
    assert.equal(after["state"], "BOOKED");
    assert.equal(errorOf(callbacks(act("nominee_register", id, q, after["version"] as number)).first)?.["code"], "FD-SERVICING-0011");
  });

  it("refuses an application it does not hold with FD-PROTOCOL-9111 (P-6)", () => {
    const o = outcome(act("application_confirm", "APP-UNKNOWN", q, 1));
    assert.equal(o.kind === "nack" ? o.code : o.kind, "FD-PROTOCOL-9111");
  });
});

describe("deposits", () => {
  const worked = "FD-EXBANK-0000912233";
  const previewOf = (msg: JsonObject) => {
    const body = sim.compose("servicing_request_preview", { depositId: worked });
    body["message"] = msg;
    return outcome(issuer.preview(message("servicing_request_preview", body, { depositId: worked })));
  };

  it("accrues the worked deposit to the spec's figure", () => {
    const o = outcome(issuer.accrual(message("deposit_accrual_read", null, { depositId: worked }, { asOf: "2026-12-18" })));
    assert.equal((((o as { body: JsonObject }).body["message"] as JsonObject)["accruedGross"] as JsonObject)["amount"], "9972.60");
  });

  it("refuses an asOf that is not a date", () => {
    const o = outcome(issuer.accrual(message("deposit_accrual_read", null, { depositId: worked }, { asOf: "18-12-2026" })));
    assert.equal(o.kind === "nack" && o.code, "FD-PROTOCOL-9102");
  });

  it("refuses a preview outside the deposit's life", () => {
    const o = previewOf({ requestType: "PREMATURE_FULL_WITHDRAWAL", requestedEffectiveDate: "2030-01-01" });
    assert.equal(o.kind === "nack" && o.code, "FD-SERVICING-0011");
  });

  it("answers a servicing type with no figures as previewApplicable: false", () => {
    const o = previewOf({ requestType: "NOMINEE_UPDATE" });
    if (o.kind === "nack") assert.equal(o.code, "FD-PARTICIPANT-0003", "a type the scheme does not declare");
    else assert.equal(((o as { body: JsonObject }).body["message"] as JsonObject)["previewApplicable"], false);
  });
});

/** Every answer the issuer gives must be one the spec allows: the SYNC response or the callback request. */
function conforms(action: string, o: InboundOutcome): void {
  if (o.kind === "sync") {
    const r = validator.response(action, o.body);
    assert.ok(r.valid, `${action} response: ${JSON.stringify(r.errors?.slice(0, 3))}`);
  } else if (o.kind === "async") {
    for (const f of o.followUps ?? []) {
      const r = validator.request(f.action, f.body);
      assert.ok(r.valid, `${f.action} request: ${JSON.stringify(r.errors?.slice(0, 3))}`);
    }
  }
}
const codeOf = (o: InboundOutcome) => (o.kind === "nack" ? o.code : o.kind);

describe("objects the issuer does not hold (P-6): refused, never invented", () => {
  const probes: [string, Record<string, string>][] = [
    ["quote_read", { quoteId: "QT-DOES-NOT-EXIST" }],
    ["application_read", { applicationId: "APP-DOES-NOT-EXIST" }],
    ["application_resume", { applicationId: "APP-DOES-NOT-EXIST" }],
    ["payment_read", { applicationId: "APP-DOES-NOT-EXIST" }],
    ["deposit_read", { depositId: "FD-DOES-NOT-EXIST" }],
    ["deposit_accrual_read", { depositId: "FD-DOES-NOT-EXIST" }],
    ["deposit_events_read", { depositId: "FD-DOES-NOT-EXIST" }],
    ["document_list", { depositId: "FD-DOES-NOT-EXIST" }],
    ["document_read", { documentId: "DOC-DOES-NOT-EXIST" }],
    ["servicing_request_read", { servicingRequestId: "SRQ-DOES-NOT-EXIST" }],
    ["servicing_request_create", { depositId: "FD-DOES-NOT-EXIST" }],
    ["servicing_request_preview", { depositId: "FD-DOES-NOT-EXIST" }],
    ["grievance_read", { grievanceId: "GRV-DOES-NOT-EXIST" }],
    ["grievance_update", { grievanceId: "GRV-DOES-NOT-EXIST" }],
    ["consent_withdraw", { consentId: "CNS-DOES-NOT-EXIST" }],
  ];
  for (const [action, params] of probes) {
    it(`${action} on ${Object.values(params)[0]} → FD-PROTOCOL-9111`, () => {
      const route = routes.routes.find((r) => r.action === action)!;
      const body = route.method === "GET" ? null : sim.compose(action, params);
      assert.equal(codeOf(issuer.handle(message(action, body, params))), "FD-PROTOCOL-9111");
    });
  }
  it("the index refuses a scheme, rate card or participant it does not list", () => {
    const idx: Identity = { ...identity, role: "INDEX" };
    const ask = (action: string, params: Record<string, string>) => issuer.handle({ ...message(action, null, params), receiver: idx });
    assert.equal(codeOf(ask("discovery_scheme_read", { schemeId: "SCH-NONE" })), "FD-PROTOCOL-9111");
    assert.equal(codeOf(ask("discovery_ratecard_read", { rateCardId: "RC-NONE" })), "FD-PROTOCOL-9111");
    assert.equal(codeOf(ask("discovery_capability_read", { subscriberId: "nobody.example.in" })), "FD-PROTOCOL-9111");
  });
  it("a grievance about a subject the caller does not hold is refused", () => {
    const body = sim.compose("grievance_raise");
    const g = (body["message"] as JsonObject)["grievance"] as JsonObject;
    g["raisedAgainst"] = identity.subscriberId;
    g["subjectType"] = "DEPOSIT";
    g["subjectRef"] = "FD-DOES-NOT-EXIST";
    assert.equal(codeOf(issuer.handle(message("grievance_raise", body))), "FD-PROTOCOL-9111");
  });
});

describe("objects the issuer holds: answered from its own records, in the spec's shapes", () => {
  const worked = "FD-EXBANK-0000912233";
  it("reads back a quote it issued, and only to the app it issued it to", () => {
    const q = quoted();
    const o = issuer.handle(message("quote_read", null, { quoteId: String(q["quoteId"]) }));
    conforms("quote_read", o);
    assert.deepEqual(((o as { body: JsonObject }).body["message"] as JsonObject)["quote"], q);
    const other = { ...message("quote_read", null, { quoteId: String(q["quoteId"]) }), signer: { subscriberId: "other.test.local", uniqueKeyId: "k1", record: {} as never } };
    assert.equal(codeOf(issuer.handle(other)), "FD-PARTICIPANT-9102");
  });

  it("registers a consent naming it, gates portfolio_query on it, and withdraws it", () => {
    const grant = sim.compose("consent_grant");
    const c = ((grant["message"] as JsonObject)["consents"] as JsonObject[])[0]!;
    assert.equal(codeOf(issuer.handle(message("consent_grant", grant))), "FD-CONSENT-9001", "the template's consent names another issuer");
    for (const x of (grant["message"] as JsonObject)["consents"] as JsonObject[]) {
      x["grantedTo"] = identity.subscriberId;
      x["purpose"] = "SERVICING";
      x["validFrom"] = "2026-09-01T00:00:00.000+05:30";
      x["validUntil"] = "2027-09-01T00:00:00.000+05:30";
    }
    const granted = issuer.handle(message("consent_grant", grant));
    conforms("consent_grant", granted);
    const pq = sim.compose("portfolio_query");
    const m = pq["message"] as JsonObject;
    m["consentId"] = "CNS-NOT-GRANTED";
    assert.equal(codeOf(issuer.handle(message("portfolio_query", pq))), "FD-CONSENT-9001");
    m["consentId"] = c["consentId"]!;
    const p = issuer.handle(message("portfolio_query", pq));
    conforms("portfolio_query", p);
    const withdrawn = issuer.handle(message("consent_withdraw", sim.compose("consent_withdraw", { consentId: String(c["consentId"]) }), { consentId: String(c["consentId"]) }));
    conforms("consent_withdraw", withdrawn);
    assert.equal(codeOf(issuer.handle(message("portfolio_query", pq))), "FD-CONSENT-9001", "a withdrawn consent no longer admits");
  });

  it("holds the worked deposit's certificate and accrual event, shown only once they exist", () => {
    const none = issuer.handle(message("document_list", null, { depositId: worked }));
    assert.deepEqual(((none as { body: JsonObject }).body["message"] as JsonObject)["documents"], [], "not yet issued on the quote day");
    assert.equal(codeOf(issuer.handle(message("document_read", null, { documentId: "DOC-EXBANK-INT-912233-2627" }))), "FD-PROTOCOL-9111");
    clock = Date.parse("2027-05-01T10:00:00.000+05:30");
    const list = issuer.handle(message("document_list", null, { depositId: worked }));
    conforms("document_list", list);
    const docs = ((list as { body: JsonObject }).body["message"] as JsonObject)["documents"] as JsonObject[];
    assert.ok(docs.length > 0);
    const doc = issuer.handle(message("document_read", null, { documentId: String(docs[0]!["documentId"]) }));
    conforms("document_read", doc);
    const ev = issuer.handle(message("deposit_events_read", null, { depositId: worked }));
    conforms("deposit_events_read", ev);
    assert.deepEqual((((ev as { body: JsonObject }).body["message"] as JsonObject)["events"] as JsonObject[]).map((e) => e["eventId"]), ["EVT-EXBANK-33119"]);
  });

  it("acknowledges a servicing request, holds it, and reads it back", () => {
    const body = sim.compose("servicing_request_create", { depositId: worked });
    const req = (body["message"] as JsonObject)["servicingRequest"] as JsonObject;
    req["depositId"] = worked;
    const created = issuer.handle(message("servicing_request_create", body, { depositId: worked }));
    conforms("servicing_request_create", created);
    const read = issuer.handle(message("servicing_request_read", null, { servicingRequestId: String(req["servicingRequestId"]) }));
    conforms("servicing_request_read", read);
    assert.equal((((read as { body: JsonObject }).body["message"] as JsonObject)["servicingRequest"] as JsonObject)["state"], "ACKNOWLEDGED");
    const other = { ...message("servicing_request_create", body, { depositId: worked }), signer: { subscriberId: "other.test.local", uniqueKeyId: "k1", record: {} as never } };
    assert.equal(codeOf(issuer.handle(other)), "FD-PARTICIPANT-9102", "another app cannot reuse a held request id");
    const otherRead = { ...message("servicing_request_read", null, { servicingRequestId: String(req["servicingRequestId"]) }), signer: other.signer };
    assert.equal(codeOf(issuer.handle(otherRead)), "FD-PARTICIPANT-9102");
  });

  it("raises, reads and updates a grievance on a deposit it holds", () => {
    const body = sim.compose("grievance_raise");
    const g = (body["message"] as JsonObject)["grievance"] as JsonObject;
    g["raisedAgainst"] = identity.subscriberId;
    g["subjectType"] = "DEPOSIT";
    g["subjectRef"] = worked;
    conforms("grievance_raise", issuer.handle(message("grievance_raise", body)));
    const id = String(g["grievanceId"]);
    conforms("grievance_read", issuer.handle(message("grievance_read", null, { grievanceId: id })));
    conforms("grievance_update", issuer.handle(message("grievance_update", sim.compose("grievance_update", { grievanceId: id }), { grievanceId: id })));
  });

  it("the index answers discovery over its own rate card, in the spec's shape", () => {
    const idx: Identity = { ...identity, role: "INDEX" };
    const o = issuer.handle({ ...message("discovery_schemes_query", sim.compose("discovery_schemes_query")), receiver: idx });
    conforms("discovery_schemes_query", o);
    const cap = issuer.handle({ ...message("discovery_capability_read", null, { subscriberId: identity.subscriberId }), receiver: idx });
    conforms("discovery_capability_read", cap);
  });
});

describe("eligibility_check (gated by consent, P-10)", () => {
  const PAN = "ABCPI1234K";
  function grant(q: JsonObject, applicationId: string, over: (c: JsonObject) => void = () => {}): string {
    const body = sim.compose("consent_grant");
    const c = ((body["message"] as JsonObject)["consents"] as JsonObject[])[0]!;
    Object.assign(c, { grantedTo: identity.subscriberId, dataFiduciary: identity.subscriberId, applicationId, consentId: `CNS-T-${applicationId}`, validFrom: "2026-09-17T09:00:00.000+05:30", validUntil: "2026-09-17T12:00:00.000+05:30" });
    over(c);
    (body["message"] as JsonObject)["consents"] = [c];
    void q;
    const o = issuer.handle(message("consent_grant", body));
    assert.equal(o.kind, "sync", JSON.stringify(o));
    return String(c["consentId"]);
  }
  const check = (id: string, q: JsonObject, consentId: string, pan: string) =>
    callbacks(act("eligibility_check", id, q, 1, (m) => Object.assign(m, { consentId, identifiers: [{ type: "PAN", value: pan }] })));

  it("refuses without a consent, in a callback the spec allows, and changes nothing", () => {
    const q = quoted();
    const { applicationId } = create(q);
    const r = check(applicationId, q, "CNS-NEVER-GRANTED", PAN);
    assert.equal(errorOf(r.first)?.["code"], "FD-CONSENT-9001");
    for (const p of r.plans) {
      const v = validator.request(p.action, p.body);
      assert.ok(v.valid, JSON.stringify(v.errors?.slice(0, 3)));
    }
    assert.equal(read(applicationId)["version"], 1);
  });

  it("refuses a consent for another purpose, or one that has lapsed", () => {
    const q = quoted();
    const { applicationId } = create(q);
    assert.equal(errorOf(check(applicationId, q, grant(q, applicationId, (c) => (c["purpose"] = "DEPOSIT_BOOKING")), PAN).first)?.["code"], "FD-CONSENT-9001");
    const { applicationId: a2 } = create(q);
    const lapsed = grant(q, a2, (c) => (c["validUntil"] = "2026-09-17T09:30:00.000+05:30"));
    assert.equal(errorOf(check(a2, q, lapsed, PAN).first)?.["code"], "FD-CONSENT-9001");
  });

  it("answers ETB_CONFIRMED for a PAN the issuer holds and NTB_CONFIRMED otherwise", () => {
    const q = quoted();
    const { applicationId } = create(q);
    const etb = check(applicationId, q, grant(q, applicationId), PAN);
    assert.equal((etb.first["eligibility"] as JsonObject)["status"], "ETB_CONFIRMED");
    for (const p of etb.plans) assert.ok(validator.request(p.action, p.body).valid);
    const { applicationId: a2 } = create(q);
    assert.equal((check(a2, q, grant(q, a2), "ZZZPZ9999Z").first["eligibility"] as JsonObject)["status"], "NTB_CONFIRMED");
  });
});

describe("application_resume (P-9)", () => {
  it("returns the application and its next step for its own token, and refuses another token", () => {
    const q = quoted();
    const { applicationId, result } = create(q);
    const token = String((result.first["application"] as JsonObject)["resumeToken"]);
    assert.match(token, /^RSM-/);
    const ask = (resumeToken: string) => {
      const body = sim.compose("application_resume", { applicationId });
      (body["message"] as JsonObject)["resumeToken"] = resumeToken;
      return issuer.handle(message("application_resume", body, { applicationId }));
    };
    const o = ask(token);
    conforms("application_resume", o);
    const m = (o as { body: JsonObject }).body["message"] as JsonObject;
    assert.equal((m["application"] as JsonObject)["applicationId"], applicationId);
    assert.equal(m["quoteStillValid"], true);
    assert.ok(["eligibility_check", "party_submit"].includes(String(m["nextAction"])));
    assert.equal(codeOf(ask("RSM-WRONG")), "FD-PROTOCOL-9111");
  });

  it("names quote_request and a RE_QUOTE action once the quote has expired", () => {
    const q = quoted();
    const { applicationId, result } = create(q);
    const token = String((result.first["application"] as JsonObject)["resumeToken"]);
    clock = Date.parse(String(q["validTill"])) + 60_000;
    const body = sim.compose("application_resume", { applicationId });
    (body["message"] as JsonObject)["resumeToken"] = token;
    const o = issuer.handle(message("application_resume", body, { applicationId }));
    conforms("application_resume", o);
    const m = (o as { body: JsonObject }).body["message"] as JsonObject;
    assert.equal(m["nextAction"], "quote_request");
    assert.equal(m["quoteStillValid"], false);
    assert.deepEqual(((m["application"] as JsonObject)["actionRequired"] as JsonObject[]).map((a) => a["actionType"]), ["RE_QUOTE"]);
    assert.equal((m["application"] as JsonObject)["applicationId"], applicationId, "the application keeps its id");
  });
});

describe("options outside the scheme's declaration (owner's decision, 7 Dec 2026)", () => {
  let q: JsonObject;
  let id: string;
  beforeEach(() => {
    q = quoted();
    id = create(q).applicationId;
  });
  const caps = () => issuer.scheme["capabilities"] as JsonObject;

  it("refuses a payment mode outside paymentModesAccepted with FD-PARTICIPANT-9103 at its fieldPath, and changes nothing", () => {
    caps()["paymentModesAccepted"] = ["UPI"];
    const confirmed = callbacks(act("application_confirm", id, q, 1)).first;
    assert.equal(errorOf(confirmed), undefined);
    const before = read(id);
    const { first } = callbacks(act("payment_instruct", id, q, Number(before["version"]), (m) => ((m["paymentInstruction"] as JsonObject)["mode"] = "IMPS")));
    assert.deepEqual([errorOf(first)?.["code"], errorOf(first)?.["fieldPath"]], ["FD-PARTICIPANT-9103", "/message/paymentInstruction/mode"]);
    assert.deepEqual(read(id), before);
    const ok = callbacks(act("payment_instruct", id, q, Number(before["version"]))).first;
    assert.equal(errorOf(ok), undefined, "a declared mode (the template's UPI) is accepted");
  });

  it("refuses a KYC method outside kycMethodsAccepted with FD-PARTICIPANT-9104 at its fieldPath, and changes nothing", () => {
    const before = read(id);
    const { first } = callbacks(act("kyc_initiate", id, q, 1, (m) => (m["method"] = "AA_MEDIATED")));
    assert.deepEqual([errorOf(first)?.["code"], errorOf(first)?.["fieldPath"]], ["FD-PARTICIPANT-9104", "/message/method"]);
    assert.deepEqual(read(id), before);
    for (const method of caps()["kycMethodsAccepted"] as string[]) {
      const fresh = create(q).applicationId;
      assert.equal(errorOf(callbacks(act("kyc_initiate", fresh, q, 1, (m) => (m["method"] = method))).first), undefined, method);
    }
  });

  it("both codes are in the error catalogue as PARTICIPANT class", () => {
    for (const code of ["FD-PARTICIPANT-9103", "FD-PARTICIPANT-9104"]) assert.equal(codes.get(code)?.class, "PARTICIPANT", code);
  });
});

describe("NOMINEE_UPDATE, carried out (P-12 as amended 7 Dec 2026)", () => {
  const worked = "FD-EXBANK-0000912233";
  let seq = 0;
  const create = (requestType: string, payload: JsonObject) => {
    const body = sim.compose("servicing_request_create", { depositId: worked });
    const req = (body["message"] as JsonObject)["servicingRequest"] as JsonObject;
    Object.assign(req, { depositId: worked, servicingRequestId: `SRQ-T-${++seq}`, requestType, payload });
    return outcome(issuer.handle(message("servicing_request_create", body, { depositId: worked })));
  };
  const deposit = () => (((outcome(issuer.handle(message("deposit_read", null, { depositId: worked }))) as { body: JsonObject }).body["message"] as JsonObject)["deposit"] as JsonObject);
  const capture = { capturedAt: "2027-01-20T18:04:49.000+05:30", capturedBy: "fd.exampledistributor.in", declarationTextVersion: "nomination-text-v1.0-en-IN", authenticationMethod: "ELECTRONIC_SIGNATURE", authenticationRef: "ESIGN-1" };
  const nominee = (partyId: string, share: number): JsonObject => ({ partyId, role: "NOMINEE", entityClass: "INDIVIDUAL_RESIDENT", residencyStatus: "RESIDENT", name: partyId, dateOfBirth: "1990-11-02", relationshipToHolder: "SON", nomineeAllocationPercent: share });

  it("completes a valid replacement in one callback that carries nomineeAcknowledgement, and the deposit holds the new nomination", () => {
    const o = create("NOMINEE_UPDATE", { nomination: { mode: "SIMULTANEOUS", nominees: [nominee("PTY-7", 70), nominee("PTY-8", 30)], capture } });
    conforms("servicing_request_create", o);
    const { first } = callbacks(o);
    assert.equal((first["servicingRequest"] as JsonObject)["state"], "COMPLETED");
    const ack = first["nomineeAcknowledgement"] as JsonObject;
    assert.deepEqual((ack["nominees"] as JsonObject[]).map((n) => [n["partyId"], n["allocationPercent"]]), [["PTY-7", 70], ["PTY-8", 30]]);
    const d = deposit();
    assert.deepEqual(((d["nomination"] as JsonObject)["nominees"] as JsonObject[]).map((n) => n["partyId"]), ["PTY-7", "PTY-8"]);
    assert.equal(d["noNomineeDeclaration"], undefined, "never both");
  });

  it("completes the opt-out; the acknowledgement carries the declaration and no nominee list", () => {
    const declaration = { declaredAt: "2027-03-10T19:42:06.000+05:30", capturedBy: "fd.exampledistributor.in", declarationTextVersion: "no-nominee-text-v1.0-en-IN" };
    const o = create("NOMINEE_UPDATE", { noNomineeDeclaration: declaration });
    conforms("servicing_request_create", o);
    const ack = callbacks(o).first["nomineeAcknowledgement"] as JsonObject;
    assert.deepEqual(ack["noNomineeDeclaration"], declaration);
    assert.equal(ack["nominees"], undefined);
    assert.equal(deposit()["nomination"], undefined, "never both");
  });

  it("rejects a replacement that breaks a rule with its code at the payload's fieldPath, and the deposit keeps what it had", () => {
    const before = deposit();
    const o = create("NOMINEE_UPDATE", { nomination: { mode: "SIMULTANEOUS", nominees: [nominee("PTY-7", 60), nominee("PTY-8", 30)], capture } });
    conforms("servicing_request_create", o);
    const req = callbacks(o).first["servicingRequest"] as JsonObject;
    assert.equal(req["state"], "REJECTED");
    assert.deepEqual([(req["rejection"] as JsonObject)["code"], (req["rejection"] as JsonObject)["fieldPath"]], ["FD-PROTOCOL-0014", "/message/servicingRequest/payload/nomination/nominees/1"]);
    assert.deepEqual(deposit(), before);
  });

  it("refuses a request type the scheme does not declare with FD-PARTICIPANT-0003", () => {
    const o = create("LIEN_MARK", {});
    assert.deepEqual([o.kind === "nack" && o.code, o.kind === "nack" && o.fieldPath], ["FD-PARTICIPANT-0003", "/message/servicingRequest/requestType"]);
  });
});
