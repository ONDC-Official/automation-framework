/**
 * The certification scenarios the runner can play, by number (upstream/scenarios.json is the catalogue).
 * Each is a list of steps; a scenario stops at its first failed step.
 */
import { randomUUID } from "node:crypto";
import type { Exchange, JsonObject } from "@ondc-fd/fd-transport";
import { request } from "@ondc-fd/fd-transport";
import { accrue, formatDate, parseDate, Ratio } from "@ondc-fd/fd-calculations";
import type { CompoundingFrequency, DayCountConvention, PayoutFrequency, RoundingRule } from "@ondc-fd/fd-calculations";
import { faults } from "./faults.ts";
import { isObj, obj, sleep, parse, nack, amountOf, expect } from "./kit.ts";
import type { Kit, Scenario } from "./kit.ts";

// ── the scenarios ───────────────────────────────────────────────────────────────────────────

const WORKED_DEPOSIT = "FD-EXBANK-0000912233";

/** NominationAuthenticationMethod, as the spec lists it. */
const NOMINATION_METHODS = ["ELECTRONIC_SIGNATURE", "AADHAAR_E_AUTHENTICATION", "INTERNET_BANKING_2FA", "MOBILE_BANKING_2FA", "WET_SIGNATURE"];

/** The nominees of the spec's examples (RegisterNomineesMinorWithAppointee): an adult son and a minor granddaughter. */
const adultNominee = (partyId: string, share?: number, extra: JsonObject = {}): JsonObject => ({ partyId, role: "NOMINEE", entityClass: "INDIVIDUAL_RESIDENT", residencyStatus: "RESIDENT", name: "Ravi Iyer", dateOfBirth: "1990-11-02", relationshipToHolder: "SON", ...(share !== undefined ? { nomineeAllocationPercent: share } : {}), ...extra });
const minorNominee = (partyId: string, share: number): JsonObject => ({ partyId, role: "NOMINEE", entityClass: "INDIVIDUAL_MINOR", residencyStatus: "RESIDENT", name: "Ananya Iyer", dateOfBirth: "2015-08-14", relationshipToHolder: "GRANDCHILD", nomineeAllocationPercent: share });

/** The scheme's declared nomination rules (capabilities.nomination), read at the index, which lists the workbench's own issuer. */
async function nominationOf(k: Kit, quote: JsonObject): Promise<JsonObject> {
  const e = await k.send("discovery_scheme_read", {}, { params: { schemeId: String(quote["schemeId"]) }, to: k.t.index });
  expect(e.status === 200, `discovery_scheme_read: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
  return obj(obj(obj(obj(parse(e.responseBody)["message"])["scheme"])["capabilities"])["nomination"]);
}

/** Sends a NOMINEE_UPDATE carrying `payload` on `depositId`; returns its callback's request and message. */
async function nomineeUpdate(k: Kit, depositId: string, payload: JsonObject): Promise<{ request: JsonObject; message: JsonObject }> {
  const body = k.t.simulator.compose("servicing_request_create", { depositId });
  const req = obj((body["message"] as JsonObject)["servicingRequest"]);
  Object.assign(req, { depositId, servicingRequestId: `SRQ-SC-${randomUUID().slice(0, 8).toUpperCase()}`, requestType: "NOMINEE_UPDATE", payload });
  const e = await k.send("servicing_request_create", body, { params: { depositId } });
  expect(e.status === 202, `servicing_request_create: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
  const message = await k.awaitOne("on_servicing_request", k.replyTo(e.messageId!));
  return { request: obj(message["servicingRequest"]), message };
}

/** A nominee_register body decided against `version`, authenticated by a method the scheme accepts, changed by `edit`. */
function nomination(k: Kit, applicationId: string, quote: JsonObject, version: number, declared: JsonObject, edit: (m: JsonObject) => void): JsonObject {
  const body = k.onApplication("nominee_register", applicationId, quote, version);
  const m = body["message"] as JsonObject;
  const accepted = (declared["authenticationMethodsAccepted"] as string[]) ?? [];
  if (accepted.length) obj(m["capture"])["authenticationMethod"] = accepted[0]!;
  edit(m);
  return body;
}

export const SCENARIOS: Record<number, Scenario> = {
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

  21: async (k, step) => {
    let quote: JsonObject = {};
    let applicationId = "";
    let declared: JsonObject = {};
    await step("an application, and the scheme's declared nomination rules", async () => {
      ({ quote } = await k.quote());
      ({ applicationId } = await k.create(quote));
      declared = await nominationOf(k, quote);
      return `${applicationId}; appointeeForMinorNominee ${String(declared["appointeeForMinorNominee"])}`;
    });
    await step("a minor nominee without an appointee → accepted, or APPOINTEE_REQUIRED where the scheme requires one", async () => {
      const body = nomination(k, applicationId, quote, 1, declared, (m) => {
        m["nominees"] = [adultNominee("PTY-2", 60), minorNominee("PTY-4", 40)];
        delete m["appointees"];
      });
      const { message } = await k.guarded("nominee_register", applicationId, body);
      if (declared["appointeeForMinorNominee"] === "REQUIRED") {
        const err = obj(k.errorOf(message));
        expect(err["code"] === "FD-PROTOCOL-0017" && err["fieldPath"] === "/message/nominees/1", `expected FD-PROTOCOL-0017 at /message/nominees/1, got ${JSON.stringify(err)}`);
        return "APPOINTEE_REQUIRED at /message/nominees/1";
      }
      expect(!k.errorOf(message), `refused: ${JSON.stringify(message["error"])}`);
      expect(isObj(obj(message["application"])["nomination"]), "the nomination is not on the application");
      return "accepted (appointee optional)";
    });
  },

  22: async (k, step) => {
    let quote: JsonObject = {};
    let applicationId = "";
    let declared: JsonObject = {};
    let version = 1;
    await step("an application, and the scheme's declared nomination rules", async () => {
      ({ quote } = await k.quote());
      ({ applicationId } = await k.create(quote));
      declared = await nominationOf(k, quote);
      return applicationId;
    });
    await step("a minor nominee with an appointee naming her in actsFor (the spec's example) → accepted", async () => {
      const body = nomination(k, applicationId, quote, version, declared, (m) => {
        m["nominees"] = [adultNominee("PTY-2", 60), minorNominee("PTY-4", 40)];
        m["appointees"] = [{ partyId: "PTY-5", role: "APPOINTEE", entityClass: "INDIVIDUAL_RESIDENT", residencyStatus: "RESIDENT", name: "Ravi Iyer", dateOfBirth: "1990-11-02", relationshipToHolder: "FATHER", actsFor: "PTY-4" }];
      });
      const { message } = await k.guarded("nominee_register", applicationId, body);
      expect(!k.errorOf(message), `refused: ${JSON.stringify(message["error"])}`);
      version = Number(obj(message["application"])["version"]);
      return `accepted, v${version}`;
    });
    await step("confirm and pay; on_deposit_booked acknowledges the minor (isMinor) and lists the appointee", async () => {
      const confirmed = await k.guarded("application_confirm", applicationId, k.onApplication("application_confirm", applicationId, quote, version));
      expect(!k.errorOf(confirmed.message), `confirm was rejected: ${JSON.stringify(confirmed.message["error"])}`);
      const paid = await k.guarded("payment_instruct", applicationId, k.onApplication("payment_instruct", applicationId, quote, Number(obj(confirmed.message["application"])["version"])));
      expect(!k.errorOf(paid.message), `payment was rejected: ${JSON.stringify(paid.message["error"])}`);
      const booked = await k.awaitOne("on_deposit_booked", k.forApplication(applicationId));
      const ack = obj(booked["nomineeAcknowledgement"]);
      const minor = ((ack["nominees"] as JsonObject[]) ?? []).find((n) => n["partyId"] === "PTY-4");
      expect(minor?.["isMinor"] === true, `the minor nominee is not marked isMinor: ${JSON.stringify(ack["nominees"])}`);
      const appointees = (ack["appointees"] as JsonObject[]) ?? [];
      expect(appointees.some((a) => a["partyId"] === "PTY-5" && a["actsFor"] === "PTY-4"), `the appointee is not listed: ${JSON.stringify(ack["appointees"])}`);
      return "PTY-4 isMinor; appointee PTY-5 acts for PTY-4";
    });
  },

  24: async (k, step) => {
    let applicationId = "";
    await step("an application to nominate on", async () => {
      ({ applicationId } = await k.create((await k.quote()).quote));
      return applicationId;
    });
    await step("a SUCCESSIVE nomination that carries allocations → refused, nothing recorded", async () => {
      const body = k.t.simulator.compose("nominee_register", { applicationId }, 1);
      const m = body["message"] as JsonObject;
      m["mode"] = "SUCCESSIVE";
      m["nominees"] = [adultNominee("PTY-3", 50, { sequence: 1 }), adultNominee("PTY-2", 50, { sequence: 2 })];
      const e = await k.send("nominee_register", body, { params: { applicationId }, fault: faults.edit("successive with allocations", () => {}) });
      // The schema forbids an allocation in SUCCESSIVE mode; an issuer that does not validate the schema reports NOMINEE_ALLOCATION_INVALID.
      const err = k.expectNack(e, (x) => x["code"] === "FD-PROTOCOL-9102" || x["code"] === "FD-PROTOCOL-0014");
      const app = await k.read(applicationId);
      expect(app["nomination"] === undefined && app["version"] === 1, "something was recorded");
      return `${String(err["code"])}, application unchanged`;
    });
  },

  25: async (k, step) => {
    let depositId = "";
    let declared: JsonObject = {};
    await step("a booked deposit, and the scheme's declared nomination rules", async () => {
      const booked = await k.book();
      depositId = String(booked.deposit["depositId"]);
      declared = await nominationOf(k, booked.quote);
      return depositId;
    });
    await step("NOMINEE_UPDATE with a complete replacement nomination (the spec's example) → COMPLETED, with nomineeAcknowledgement", async () => {
      const accepted = (declared["authenticationMethodsAccepted"] as string[]) ?? [];
      const nominationBody: JsonObject = {
        mode: "SIMULTANEOUS",
        nominees: [adultNominee("PTY-2", 33.33), { ...adultNominee("PTY-3", 33.33), name: "Meera Iyer", dateOfBirth: "1993-04-19", relationshipToHolder: "DAUGHTER" }, minorNominee("PTY-4", 33.34)],
        appointees: [{ partyId: "PTY-5", role: "APPOINTEE", entityClass: "INDIVIDUAL_RESIDENT", residencyStatus: "RESIDENT", name: "Ravi Iyer", dateOfBirth: "1990-11-02", relationshipToHolder: "FATHER", actsFor: "PTY-4" }],
        capture: { capturedAt: "2027-01-20T18:04:49.000+05:30", capturedBy: "fd.exampledistributor.in",declarationTextVersion: "nomination-text-v1.0-en-IN", authenticationMethod: accepted[0] ?? "ELECTRONIC_SIGNATURE", authenticationRef: `ESIGN-SC-${randomUUID().slice(0, 8)}` },
      };
      const { request: req, message } = await nomineeUpdate(k, depositId, { nomination: nominationBody });
      expect(req["state"] === "COMPLETED", `state ${String(req["state"])}: ${JSON.stringify(req["rejection"] ?? {})}`);
      const ack = obj(message["nomineeAcknowledgement"]);
      expect(ack["acknowledged"] === true, `no nomineeAcknowledgement: ${JSON.stringify(message).slice(0, 300)}`);
      const nominees = (ack["nominees"] as JsonObject[]) ?? [];
      expect(nominees.map((n) => `${String(n["partyId"])}:${String(n["allocationPercent"])}:${String(n["isMinor"])}`).join(",") === "PTY-2:33.33:false,PTY-3:33.33:false,PTY-4:33.34:true", `nominees ${JSON.stringify(nominees)}`);
      expect(((ack["appointees"] as JsonObject[]) ?? []).some((a) => a["partyId"] === "PTY-5" && a["actsFor"] === "PTY-4"), `appointees ${JSON.stringify(ack["appointees"])}`);
      return `COMPLETED; ${nominees.length} nominees acknowledged, appointee PTY-5 for PTY-4`;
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

  40: async (k, step) => {
    let quote: JsonObject = {};
    let applicationId = "";
    let method = "";
    await step("an application, and a method the scheme does not accept", async () => {
      ({ quote } = await k.quote());
      ({ applicationId } = await k.create(quote));
      const accepted = ((await nominationOf(k, quote))["authenticationMethodsAccepted"] as string[]) ?? [];
      method = NOMINATION_METHODS.find((x) => !accepted.includes(x)) ?? "";
      expect(method !== "", "the scheme accepts every authentication method: there is none to refuse");
      return `${method} (accepted: ${accepted.join(", ")})`;
    });
    await step("a nomination authenticated that way → FD-PROTOCOL-0019 at /message/capture/authenticationMethod; nothing recorded", async () => {
      const body = k.onApplication("nominee_register", applicationId, quote, 1);
      obj(obj(body["message"])["capture"])["authenticationMethod"] = method;
      const { message } = await k.guarded("nominee_register", applicationId, body);
      const err = obj(k.errorOf(message));
      expect(err["code"] === "FD-PROTOCOL-0019" && err["fieldPath"] === "/message/capture/authenticationMethod", `expected FD-PROTOCOL-0019 at /message/capture/authenticationMethod, got ${JSON.stringify(err)}`);
      const app = await k.read(applicationId);
      expect(app["nomination"] === undefined && app["version"] === 1, "something was recorded");
      return "NOMINATION_AUTHENTICATION_INSUFFICIENT, application unchanged";
    });
  },

  42: async (k, step) => {
    let depositId = "";
    await step("a booked deposit", async () => {
      depositId = String((await k.book()).deposit["depositId"]);
      return depositId;
    });
    await step("NOMINEE_UPDATE with the opt-out → COMPLETED; nomineeAcknowledgement carries the declaration, not a nominee list", async () => {
      const declaration = { declaredAt: "2027-03-10T19:42:06.000+05:30", capturedBy: "fd.exampledistributor.in", declarationTextVersion: "no-nominee-text-v1.0-en-IN" };
      const { request: req, message } = await nomineeUpdate(k, depositId, { noNomineeDeclaration: declaration });
      expect(req["state"] === "COMPLETED", `state ${String(req["state"])}: ${JSON.stringify(req["rejection"] ?? {})}`);
      const ack = obj(message["nomineeAcknowledgement"]);
      expect(ack["acknowledged"] === true && isObj(ack["noNomineeDeclaration"]), `the acknowledgement does not carry the declaration: ${JSON.stringify(ack)}`);
      expect(ack["nominees"] === undefined, `the acknowledgement lists nominees: ${JSON.stringify(ack["nominees"])}`);
      return "COMPLETED; the opt-out acknowledged";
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
