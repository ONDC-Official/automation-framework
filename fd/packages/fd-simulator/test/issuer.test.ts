/**
 * The playground issuer (IssuerModel), driven directly with a fixed clock: pricing, each guard on
 * application_create and on the version-guarded actions, and booking. A guard that refuses must
 * leave the application exactly as it was, except for the quote-expiry transition the spec makes.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { Identity, InboundMessage, InboundOutcome, JsonObject, OutboundPlan } from "@ondc-fd/fd-edge";
import { termsDigest } from "@ondc-fd/fd-engine";
import { ErrorCodes, loadErrorCatalogue } from "@ondc-fd/fd-errors";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { FdValidator, loadSchemaBundle } from "@ondc-fd/fd-schemas";
import { loadTemplates } from "@ondc-fd/fd-templates";
import { generateKeyPair, verifyBytes } from "@ondc-fd/fd-wire";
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

  it("leaves an application it does not know to the templates (P-6)", () => {
    assert.equal(act("application_confirm", "APP-UNKNOWN", q, 1), undefined);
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
