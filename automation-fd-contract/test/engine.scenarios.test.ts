/**
 * M6 adversarial scenarios: the directives the playground passes from a flow step's
 * `fdScenario` (D-4), and what the judge makes of each side's answer.
 */
import { describe, expect, it } from "vitest";
import type { Finding, Inbound, Json } from "../src/index.js";
import { ROUTES } from "./helpers.js";
import { Pair, stored } from "./journey.js";

const rules = (findings: Finding[]) => findings.map((f) => f.rule);

function ack(body: Json): Json {
  return { context: structuredClone(body.context), message: { ack: { status: "ACK" } } };
}

function nack(body: Json, code: string): Json {
  return {
    context: structuredClone(body.context),
    message: { ack: { status: "NACK" } },
    error: { code, class: "PROTOCOL", reason: "FIELD_CONSTRAINT_VIOLATED", message: "duplicate delivery", obligedParty: "N-02 DEPOSIT_ISSUER", retryable: false, fieldPath: "/context/message_id" },
  };
}

describe("the workbench as issuer: a refusal the step's scenario forces is decided at observe", () => {
  it("FD-PRODUCT-0007 on application_confirm: QUOTE_EXPIRED, no finding, and the re-quote states the version it moves to (scenario 6)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_read"); // version 7, KYC_COMPLETE
    const issuer = pair.issuer.engine;
    const request = await pair.app.engine.draft(pair.app.state, { action: "application_confirm" });
    pair.app.state = stored(pair.app.engine.sent(request.state, { action: "application_confirm", body: request.body, pathParams: request.pathParams }));
    const inbound: Inbound = { body: request.body, action: "application_confirm", pathParams: request.pathParams, scenario: { expectError: "FD-PRODUCT-0007" } };
    const seen = await issuer.observe(pair.issuer.state, inbound);
    expect(seen.findings).toEqual([]);
    expect(seen.verdict).toMatchObject({ accepted: false, error: { code: "FD-PRODUCT-0007" } });
    const held = Object.values(seen.state.applications)[0];
    expect(held).toMatchObject({ state: "QUOTE_EXPIRED", version: 8 });
    expect(Date.parse(seen.state.quotes[held?.quoteId as string]?.validTill as string)).toBeLessThanOrEqual(pair.clock.now().getTime());

    const callback = await issuer.draft(stored(seen.state), { action: "on_application_confirm", answering: inbound, scenario: { expectError: "FD-PRODUCT-0007" } });
    expect(callback.body.message.error).toMatchObject({ code: "FD-PRODUCT-0007", reason: "QUOTE_EXPIRED", reference: held?.quoteId });
    expect(callback.body.message.application).toMatchObject({ state: "QUOTE_EXPIRED", version: 8 });
    pair.issuer.state = stored(issuer.sent(callback.state, { action: "on_application_confirm", body: callback.body, answering: request.messageId as string }));
    // The app had not asked for it: the state explains it only if the quote had expired by the
    // app's own clock. Here it had not, so a judge of the issuer would object; the workbench is
    // the issuer, so only the participant's handling matters.
    const judged = await pair.app.engine.observe(pair.app.state, { body: callback.body, action: "on_application_confirm" });
    pair.app.state = stored(judged.state);

    // The app re-quotes with previousQuoteId; the answer states version 9.
    const requote = await pair.request("quote_request", { userInputs: { requote: true } });
    expect(requote.request.body.message).toMatchObject({ previousQuoteId: held?.quoteId });
    expect(requote.answer?.body.fdEnvelope.correlation).toMatchObject({ applicationVersion: 9 });
    expect(requote.workbenchFindings).toEqual([]);
    expect(Object.values(pair.app.state.applications)[0]?.version).toBe(9);
    // So the confirm against the new quote goes through without a re-read.
    const confirm = await pair.request("application_confirm");
    expect([...confirm.workbenchFindings, ...confirm.participantFindings]).toEqual([]);
    expect(confirm.answer?.body.message.application).toMatchObject({ state: "FUNDING_PENDING", version: 10 });
  });

  it("a stale request meets the version guard before a forced refusal", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_read");
    const request = await pair.app.engine.draft(pair.app.state, { action: "application_confirm", scenario: { staleVersion: true } });
    const seen = await pair.issuer.engine.observe(pair.issuer.state, { body: request.body, action: "application_confirm", pathParams: request.pathParams, scenario: { expectError: "FD-PRODUCT-0007" } });
    expect(rules(seen.findings)).toEqual(["journey.version-guard"]);
    expect(seen.verdict?.error?.code).toBe("FD-PROTOCOL-0011");
  });

  it("any other forced code refuses without a change, and without a finding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("party_submit"); // version 3
    const request = await pair.app.engine.draft(pair.app.state, { action: "kyc_initiate" });
    const seen = await pair.issuer.engine.observe(pair.issuer.state, { body: request.body, action: "kyc_initiate", pathParams: request.pathParams, scenario: { expectError: "FD-PROTOCOL-0012", fieldPath: "/message/partyId" } });
    expect(seen.findings).toEqual([]);
    expect(seen.verdict?.error).toMatchObject({ code: "FD-PROTOCOL-0012", fieldPath: "/message/partyId" });
    expect(Object.values(seen.state.applications)[0]?.version).toBe(3);
  });
});

describe("the workbench as issuer: an older snapshot delivered late (scenario 38)", () => {
  it("on_kyc_initiate after on_kyc_status carries version 4; the app keeps 5 and its next request says 5", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("party_submit"); // version 3
    const issuer = pair.issuer.engine;
    // kyc_initiate arrives and is accepted (version 4), but its callback is held back.
    const request = await pair.app.engine.draft(pair.app.state, { action: "kyc_initiate" });
    pair.app.state = stored(pair.app.engine.sent(request.state, { action: "kyc_initiate", body: request.body, pathParams: request.pathParams }));
    const inbound: Inbound = { body: request.body, action: "kyc_initiate", pathParams: request.pathParams };
    pair.issuer.state = stored((await issuer.observe(pair.issuer.state, inbound)).state);
    // The webhook overtakes it: version 5.
    const status = await pair.webhook("on_kyc_status");
    expect(status.draft.body.message.application.version).toBe(5);
    expect(status.findings).toEqual([]);
    // The callback, late, with the snapshot the request's acceptance produced.
    const late = await issuer.draft(pair.issuer.state, { action: "on_kyc_initiate", answering: inbound, scenario: { staleSnapshot: true } });
    expect(late.body.message.application.version).toBe(4);
    expect(late.body.fdEnvelope.correlation.applicationVersion).toBe(4);
    expect(late.body.message.application.state).toBe("KYC_PENDING");
    pair.issuer.state = stored(issuer.sent(late.state, { action: "on_kyc_initiate", body: late.body, answering: request.messageId as string }));
    expect(Object.values(pair.issuer.state.applications)[0]?.version).toBe(5); // a lower version never replaces a higher one
    const judged = await pair.app.engine.observe(pair.app.state, { body: late.body, action: "on_kyc_initiate" });
    expect(judged.findings).toEqual([]);
    pair.app.state = stored(judged.state);
    const next = await pair.request("account_link");
    expect(next.request.body.fdEnvelope.correlation.applicationVersion).toBe(5);
    expect([...next.workbenchFindings, ...next.participantFindings]).toEqual([]);
  });

  it("an app that adopts the late snapshot sends version 4 and meets the version guard", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("kyc_initiate"); // version 4
    await pair.webhook("on_kyc_status"); // version 5
    const request = await pair.app.engine.draft(pair.app.state, { action: "account_link", scenario: { staleVersion: 4 } });
    const seen = await pair.issuer.engine.observe(pair.issuer.state, { body: request.body, action: "account_link", pathParams: request.pathParams });
    expect(seen.findings).toEqual([expect.objectContaining({ rule: "journey.version-guard", reference: "5" })]);
  });

  it("a version that was never held is refused at the draft", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    await expect(pair.issuer.engine.draft(pair.issuer.state, { action: "on_kyc_status", scenario: { staleSnapshot: 7, outOfOrder: true } })).rejects.toThrow(/staleSnapshot/);
  });
});

describe("the workbench as issuer judges each acknowledgement (scenario 12)", () => {
  async function booked() {
    const pair = await Pair.create();
    await pair.bookUntil("payment_report");
    const issuer = pair.issuer.engine;
    const draft = await issuer.draft(pair.issuer.state, { action: "on_deposit_booked" });
    let state = issuer.sent(draft.state, { action: "on_deposit_booked", body: draft.body, pathParams: draft.pathParams });
    // Four more deliveries of the same bytes.
    for (let i = 0; i < 4; i++) state = issuer.sent(state, { action: "on_deposit_booked", body: draft.body, pathParams: draft.pathParams, replay: true });
    return { pair, issuer, state: stored(state), body: draft.body };
  }

  it("five identical acknowledgements: every receipt is recorded, no finding", async () => {
    const { issuer, state: start, body } = await booked();
    let state = start;
    for (let i = 0; i < 5; i++) {
      const seen = await issuer.observe(state, { body: ack(body), action: "on_deposit_booked", httpStatus: 200 });
      expect(seen.findings).toEqual([]);
      state = stored(seen.state);
    }
    const receipts = state.engine.messages.filter((m) => m.direction === "in" && m.leg === "response" && m.inReplyTo === body.context.message_id);
    expect(receipts).toHaveLength(5);
    expect(state.engine.messages.filter((m) => m.direction === "out" && m.action === "on_deposit_booked")).toHaveLength(5);
    expect(Object.keys(state.deposits)).toHaveLength(1);
  });

  it("a redelivery answered with a NACK → findings: the refusal and the different answer", async () => {
    const { issuer, state: start, body } = await booked();
    const first = await issuer.observe(start, { body: ack(body), action: "on_deposit_booked", httpStatus: 200 });
    const second = await issuer.observe(stored(first.state), { body: nack(body, "FD-PROTOCOL-0003"), action: "on_deposit_booked", httpStatus: 200 });
    expect(rules(second.findings)).toEqual(expect.arrayContaining(["app.acknowledgement", "app.redelivery-ack"]));
    expect(second.findings.find((f) => f.rule === "app.redelivery-ack")?.requirementIds).toContain("DP-13");
  });

  it("a redelivery answered with another HTTP status → finding", async () => {
    const { issuer, state: start, body } = await booked();
    const first = await issuer.observe(start, { body: ack(body), action: "on_deposit_booked", httpStatus: 200 });
    const second = await issuer.observe(stored(first.state), { body: ack(body), action: "on_deposit_booked", httpStatus: 202 });
    expect(rules(second.findings)).toContain("app.redelivery-ack");
  });

  it("an acknowledgement of nothing the workbench sent → finding", async () => {
    const { issuer, state, body } = await booked();
    const stray = ack(body);
    stray.context.message_id = "00000000-0000-4000-8000-ffffffffffff";
    const seen = await issuer.observe(state, { body: stray, action: "on_deposit_booked", httpStatus: 200 });
    expect(rules(seen.findings)).toContain("app.acknowledgement");
  });
});

describe("the workbench as investor app judges the issuer's refusals and replays", () => {
  it("FD-PROTOCOL-0012 without a fieldPath → finding (scenario 37)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("party_submit");
    const request = await pair.app.engine.draft(pair.app.state, { action: "party_submit", scenario: { mutate: ['$.message.parties[0].identifiers[0].value="ABCPI9999Z"'], expectError: "FD-PROTOCOL-0012" } });
    pair.app.state = stored(pair.app.engine.sent(request.state, { action: "party_submit", body: request.body, pathParams: request.pathParams }));
    const inbound: Inbound = { body: request.body, action: "party_submit", pathParams: request.pathParams };
    const seen = await pair.issuer.engine.observe(pair.issuer.state, inbound);
    // A refusal that does not name the field (schema-invalid, as some issuers send it).
    const answer = await pair.issuer.engine.draft(seen.state, { action: "on_party_submit", answering: inbound, scenario: { mutate: ["$.message.error.fieldPath=undefined"] } });
    const judged = await pair.app.engine.observe(pair.app.state, { body: answer.body, action: "on_party_submit" });
    expect(rules(judged.findings)).toContain("issuer.refusal-field-path");
    // With it, the same refusal is what the app expected.
    const named = await pair.issuer.engine.draft(seen.state, { action: "on_party_submit", answering: inbound });
    expect((await pair.app.engine.observe(pair.app.state, { body: named.body, action: "on_party_submit" })).findings).toEqual([]);
  });

  it("a correct retry of a guarded request keeps the original's expectation, not a deduced one (scenario 35)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("account_link"); // version 6
    await pair.request("nominee_register"); // decided against 6, now 7
    const retry = await pair.app.engine.draft(pair.app.state, { action: "nominee_register", scenario: { retry: true } });
    const state = pair.app.engine.sent(retry.state, { action: "nominee_register", body: retry.body, pathParams: retry.pathParams });
    const records = state.engine.messages.filter((m) => m.direction === "out" && m.action === "nominee_register");
    expect(records).toHaveLength(2);
    expect(records[1]?.replayOf).toBe(records[0]?.seq);
    expect(records[1]?.expectError).toBeUndefined();
  });

  it("the acknowledgement of a retried request differs from the original's → finding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("account_link");
    const route = ROUTES.get("nominee_register");
    const request = await pair.app.engine.draft(pair.app.state, { action: "nominee_register" });
    let state = pair.app.engine.sent(request.state, { action: "nominee_register", body: request.body, pathParams: request.pathParams });
    state = stored((await pair.app.engine.observe(state, { body: ack(request.body), action: "nominee_register", httpStatus: 202 })).state);
    const retry = await pair.app.engine.draft(state, { action: "nominee_register", scenario: { retry: true } });
    state = pair.app.engine.sent(retry.state, { action: "nominee_register", body: retry.body, pathParams: retry.pathParams });
    const same = await pair.app.engine.observe(state, { body: ack(request.body), action: "nominee_register", httpStatus: route.mode === "ASYNC_ACK_CALLBACK" ? 202 : 200 });
    expect(same.findings).toEqual([]);
    const refused = await pair.app.engine.observe(state, { body: nack(request.body, "FD-PROTOCOL-0011"), action: "nominee_register", httpStatus: 200 });
    expect(rules(refused.findings)).toContain("issuer.replay-response");
  });
});

describe("a message the workbench sends to be refused (scenario.expectRefusal, phase 3)", () => {
  /** The issuer delivers on_action_required with a reserved actionType, expecting the app to refuse it. */
  async function reservedWebhook(expectRefusal: unknown) {
    const pair = await Pair.create();
    await pair.bookUntil("party_submit");
    const issuer = pair.issuer.engine;
    const draft = await issuer.draft(pair.issuer.state, {
      action: "on_action_required",
      scenario: { expectRefusal },
      userInputs: { actionRequired: [{ actionType: "PARTY_ACTION_PENDING", description: "reserved on purpose" }] },
    });
    const state = stored(issuer.sent(draft.state, { action: "on_action_required", body: draft.body, pathParams: draft.pathParams }));
    return { issuer, state, body: draft.body };
  }
  /** The investor app's NACK of the webhook, with an error of the given class and reason. */
  const refusal = (body: Json, cls: string, reason: string): Json => ({
    context: structuredClone(body.context),
    message: { ack: { status: "NACK" } },
    error: { code: "FD-PROTOCOL-0099", class: cls, reason, message: "reserved value", obligedParty: "N-02 DEPOSIT_ISSUER", retryable: false },
  });

  // An array expectation: a refusal of any listed class satisfies it.
  it("the app refuses it with an error of an expected class: no finding", async () => {
    const { issuer, state, body } = await reservedWebhook(["ELIGIBILITY", "PRODUCT"]);
    const seen = await issuer.observe(state, { body: refusal(body, "PRODUCT", "FIELD_CONSTRAINT_VIOLATED"), action: "on_action_required", httpStatus: 200 });
    expect(rules(seen.findings)).not.toContain("app.expected-refusal");
    expect(rules(seen.findings)).not.toContain("app.acknowledgement");
  });

  // An ACK where a refusal was expected is the app's defect.
  it("the app acknowledges it: app.expected-refusal", async () => {
    const { issuer, state, body } = await reservedWebhook(["ELIGIBILITY", "PRODUCT"]);
    const seen = await issuer.observe(state, { body: ack(body), action: "on_action_required", httpStatus: 200 });
    expect(seen.findings).toEqual([expect.objectContaining({ rule: "app.expected-refusal", detail: expect.stringContaining("acknowledged") })]);
  });

  // A `|` string expectation: a refusal of an unlisted class does not satisfy it.
  it("the app refuses it with an error of another class: app.expected-refusal", async () => {
    const { issuer, state, body } = await reservedWebhook("ELIGIBILITY|PRODUCT");
    const seen = await issuer.observe(state, { body: refusal(body, "PROTOCOL", "FIELD_CONSTRAINT_VIOLATED"), action: "on_action_required", httpStatus: 200 });
    expect(rules(seen.findings)).toContain("app.expected-refusal");
  });

  it("the investor side: an issuer that accepts a request sent to be refused is caught", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    // The request a correct issuer would refuse, judged by reason; this issuer accepts it.
    // (Pair names sides from the workbench-as-issuer view: the app engine's verdict is participantFindings.)
    const accepted = await pair.request("eligibility_check", { scenario: { expectRefusal: "CONSENT_ABSENT_OR_EXPIRED" } });
    expect(accepted.participantFindings).toEqual([expect.objectContaining({ rule: "issuer.expected-refusal", detail: expect.stringContaining("accepted") })]);
  });
});
