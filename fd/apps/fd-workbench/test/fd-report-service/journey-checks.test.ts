/**
 * The report's journey checks (workbench/report/journey/): each one fires on the one thing it is
 * about, on messages that are otherwise a correct journey, and is silent on the correct journey.
 * The report end to end (every flow's report PASSes for a correct participant, saved as the report
 * service saves it) is in workbench.test.ts.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { JsonObject } from "@ondc-fd/fd-transport";
import { JOURNEY_CHECKS, judgeJourney } from "../../src/fd-report-service/services/journey/journey-checks.ts";
import type { JMessage } from "../../src/fd-report-service/services/journey/journey-checks.ts";

const INR = (amount: string) => ({ amount, currency: "INR", minorUnits: 2 });
const T0 = Date.parse("2026-11-30T10:00:00.000+05:30");
const ts = (min: number) => new Date(T0 + min * 60_000).toISOString();
const APP = "APP-1";
const corr = (c: JsonObject) => ({ fdEnvelope: { correlation: c } });

let n = 0;
const req = (action: string, message: JsonObject, c: JsonObject = {}, request?: JMessage): JMessage => ({ key: `${action}_${++n}`, action, from: action.startsWith("on_") ? "DEPOSIT_ISSUER" : "INVESTOR_APP", kind: "request", body: { ...corr(c), message }, at: ts(n), refused: false, ...(request ? { request } : {}) });
const answer = (to: JMessage, body: JsonObject): JMessage => ({ key: to.key, action: to.action, from: "DEPOSIT_ISSUER", kind: "answer", body, at: ts(++n), request: to, refused: body["error"] !== undefined });

const QUOTE = { quoteId: "Q-1", schemeId: "S-1", requestedAmount: INR("100000.00"), tenure: { duration: 1, unit: "YEAR" }, payoutFrequency: "CUMULATIVE", interestRate: { value: "7.10" }, effectiveYield: { value: "7.29" }, projectedMaturityDate: "2027-12-01", projectedMaturityAmount: INR("107290.00"), prematureWithdrawalTerms: { allowed: true }, termsDigest: { algorithm: "BLAKE2B-512-JCS", value: "D1" }, validFrom: ts(0), validTill: ts(45) };
const SOURCE = { accountDataType: "VPA", vpa: "k*****@examplepsp" };
const PAYMENT = { paymentInstructionId: "PAY-1", applicationId: APP, amount: INR("100000.00"), sourceAccount: SOURCE, state: "INITIATED" };
/** An application snapshot; an `extra` key set to undefined is left out. */
const app = (version: number, state: string, extra: Record<string, unknown> = {}): JsonObject => {
  const a: Record<string, unknown> = { applicationId: APP, version, state, quoteId: "Q-1", quoteDigest: { algorithm: "BLAKE2B-512-JCS", value: "D1" }, obligedParty: "A-01 investor", slaDeadline: ts(600), ...extra };
  for (const k of Object.keys(a)) if (a[k] === undefined) delete a[k];
  return a as JsonObject;
};

/** A correct journey up to booking, and the parts each case changes. */
function journey(change: (j: Record<string, JsonObject>) => void = () => {}): JMessage[] {
  n = 0;
  const j: Record<string, JsonObject> = {
    quote: structuredClone(QUOTE),
    created: app(1, "QUOTED"),
    payment: { ...structuredClone(PAYMENT), state: "REALISED" },
    funded: app(2, "FUNDING_PENDING"),
    deposit: { depositId: "FD-1", applicationId: APP, quoteId: "Q-1", principal: INR("100000.00"), rate: { value: "7.10" }, effectiveYield: { value: "7.29" }, tenure: { duration: 1, unit: "YEAR" }, payoutFrequency: "CUMULATIVE", maturityDate: "2027-12-01", maturityAmount: INR("107290.00"), prematureWithdrawalTerms: { allowed: true }, quoteDigest: { algorithm: "BLAKE2B-512-JCS", value: "D1" } },
    booked: app(3, "BOOKED", { obligedParty: undefined, slaDeadline: undefined }),
  };
  change(j);
  const quoteReq = req("quote_request", { schemeId: "S-1", depositTerms: { principal: INR("100000.00"), tenure: { duration: 1, unit: "YEAR" }, payoutFrequency: "CUMULATIVE" } });
  const create = req("application_create", { application: { applicationId: APP, quoteId: "Q-1" } }, { applicationId: APP, quoteId: "Q-1" });
  const pay = req("payment_instruct", { paymentInstruction: structuredClone(PAYMENT) }, { applicationId: APP, applicationVersion: 1 });
  return [
    quoteReq,
    answer(quoteReq, { message: { quote: j["quote"]! } }),
    create,
    req("on_application_create", { application: j["created"]! }, { applicationId: APP, applicationVersion: 1 }, create),
    pay,
    req("on_payment_instruct", { application: j["funded"]!, paymentInstruction: j["payment"]! }, { applicationId: APP, applicationVersion: 2 }, pay),
    req("on_deposit_booked", { application: j["booked"]!, deposit: j["deposit"]! }, { applicationId: APP, depositId: "FD-1" }),
  ];
}

/** What the journey checks find (failed lines), and what they passed. */
const fired = (messages: JMessage[]) => [...judgeJourney(messages, "f").values()].flatMap((l) => l.failed);
const passedLines = (messages: JMessage[]) => [...judgeJourney(messages, "f").values()].flatMap((l) => l.passed);

describe("the report's journey checks (each fires once, on its own thing)", () => {
  it("a correct journey: nothing found, and each check that applied has a passed line, as Beckn's L2 lines read", () => {
    assert.deepEqual(fired(journey()), []);
    const passed = passedLines(journey());
    for (const id of ["FD-APP-001", "FD-QOT-001", "FD-PAY-001", "FD-DEP-001"]) assert.ok(passed.some((l) => l.startsWith(`[f] ${id}: `)), `${id} in ${passed.join(" | ")}`);
  });

  const cases: [string, (j: Record<string, JsonObject>) => void, RegExp][] = [
    ["application: a version not incremented by one", (j) => ((j["funded"]!["version"] = 3), (j["booked"]!["version"] = 4)), /accepting payment_instruct decided against version 1 must give version 2, not 3/],
    ["application: an identifier's value returned", (j) => (j["created"]!["parties"] = [{ identifiers: [{ type: "PAN", value: "ABCPX1234K" }] }]), /only maskedValue may be returned \(\/message\/application\/parties\/0\/identifiers\/0\/value\)/],
    ["application: on a quote the investor app does not hold", (j) => (j["funded"]!["quoteId"] = "Q-9"), /the application is on quote Q-9, but the investor app holds Q-1/],
    ["quote: valid for less than 30 minutes", (j) => (j["quote"]!["validTill"] = ts(10)), /validTill is 10 minutes after validFrom; the minimum is 30/],
    ["quote: not the tenure asked for", (j) => ((j["quote"]!["tenure"] = { duration: 2, unit: "YEAR" }), (j["deposit"]!["tenure"] = { duration: 2, unit: "YEAR" })), /the tenure is not the one requested/],
    ["payment: not the quoted principal", (j) => (j["payment"]!["amount"] = INR("90000.00")), /the payment instruction's amount 90000.00 is not the quoted principal/],
    ["deposit: not the quoted rate", (j) => (j["deposit"]!["rate"] = { value: "6.90" }), /deposit.rate is not the quote's/],
  ];
  for (const [name, change, expected] of cases) {
    it(name, () => {
      const found = fired(journey(change));
      assert.equal(found.length, 1, found.join(" | "));
      assert.match(found[0]!, expected);
    });
  }

  it("refund: to an account other than the payment's source, and the application not REFUND_PENDING", () => {
    const ms = journey((j) => (j["booked"] = app(3, "FUNDED")));
    ms.pop();
    ms.push(req("on_refund_status", { refund: { refundId: "R-1", applicationId: APP, paymentInstructionId: "PAY-1", amount: INR("100000.00"), destinationAccount: { accountDataType: "VPA", vpa: "x*****@otherpsp" }, trigger: "VKYC_WINDOW_LAPSED", state: "INITIATED", slaDeadline: ts(60) }, application: app(4, "REFUND_PENDING", { obligedParty: "N-02 DEPOSIT_ISSUER" }) }, { applicationId: APP }));
    const found = fired(ms);
    assert.equal(found.length, 1, found.join(" | "));
    assert.match(found[0]!, /a refund returns to the source account \(FD-REF-03\)/);
  });

  it("cancellation: no funds realised, yet not CANCELLED", () => {
    const ms = journey().slice(0, 4);
    const cancel = req("application_cancel", { cancelledBy: "INVESTOR" }, { applicationId: APP, applicationVersion: 1 });
    ms.push(cancel, req("on_application_cancel", { application: app(2, "REFUND_PENDING", { obligedParty: "N-02 DEPOSIT_ISSUER" }) }, { applicationId: APP }, cancel));
    const found = fired(ms);
    assert.equal(found.length, 1, found.join(" | "));
    assert.match(found[0]!, /no funds were realised, so the cancellation leaves the application CANCELLED, not REFUND_PENDING/);
  });

  it("state change: a non-terminal state with no obligedParty", () => {
    const ms = journey().slice(0, 4);
    ms.push(req("on_application_state_change", { application: app(2, "KYC_PENDING", { obligedParty: undefined }) }, { applicationId: APP }));
    const found = fired(ms);
    assert.equal(found.length, 1, found.join(" | "));
    assert.match(found[0]!, /KYC_PENDING names no obligedParty/);
  });

  it("action required: the application left in a state that is not a stall", () => {
    const ms = journey().slice(0, 4);
    ms.push(req("on_action_required", { actionRequired: [{ actionType: "RESUBMIT_DOCUMENT", deadline: ts(600) }], application: app(2, "KYC_COMPLETE") }, { applicationId: APP }));
    const found = fired(ms);
    assert.equal(found.length, 1, found.join(" | "));
    assert.match(found[0]!, /an action required is a stall, not a failure: the application is KYC_COMPLETE/);
  });

  it("withdrawal: an accepted withdrawal that leaves the consent GRANTED", () => {
    n = 0;
    const consent = { consentId: "C-1", purpose: "DEPOSIT_BOOKING", dataCategories: ["IDENTITY"], state: "GRANTED", withdrawalConsequences: [{ consequence: "PROCESSING_STOPS", dataCategory: "IDENTITY" }] };
    const grant = req("consent_grant", { consents: [consent] });
    const withdraw = req("consent_withdraw", {});
    const ms = [grant, answer(grant, { message: { consents: [consent] } }), withdraw, req("on_consent_withdraw", { consent: { ...consent, state: "GRANTED" }, consequences: [{ dataCategory: "IDENTITY", outcome: "PROCESSING_STOPPED" }] }, {}, withdraw)];
    const found = fired(ms);
    assert.equal(found.length, 1, found.join(" | "));
    assert.match(found[0]!, /consent C-1 is GRANTED once its withdrawal is accepted; it must be WITHDRAWN/);
  });

  it("each journey check kind is listed once", () => assert.deepEqual(JOURNEY_CHECKS.map((c) => c.name), ["application", "quote", "payment", "deposit", "refund", "cancellation", "state-change", "action-required", "withdrawal"]));
});
