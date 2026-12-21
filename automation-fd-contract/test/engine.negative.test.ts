/**
 * Negative cases. Each runs the two-sided harness, so a refusal drafted by one engine is judged
 * by the other: the workbench's findings name the wrong-doer's rule, and the side that sent a
 * message wrong on purpose (`scenario`) expects the refusal and reports nothing.
 */
import { describe, expect, it } from "vitest";
import { applyMutations, createEngine, defaultFixtures, ESTABLISHED_FIELDS, isAcknowledgement, type Finding, type Json } from "../src/index.js";
import { SPEC } from "./helpers.js";
import { APP, keypair, Pair, stored } from "./journey.js";
import { schemaErrors } from "./schema.js";

const rules = (findings: Finding[]) => findings.map((f) => f.rule);

describe("the workbench as issuer refuses what a correct issuer refuses", () => {
  it("a stale applicationVersion → FD-PROTOCOL-0011, the current version in reference (scenario 34)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("eligibility_check"); // version 2
    const x = await pair.request("party_submit", { scenario: { staleVersion: true } });
    expect(x.request.body.fdEnvelope.correlation.applicationVersion).toBe(1);
    expect(x.workbenchFindings).toEqual([
      expect.objectContaining({ rule: "journey.version-guard", errorCode: "FD-PROTOCOL-0011", reference: "2", fieldPath: "/fdEnvelope/correlation/applicationVersion", requirementIds: expect.arrayContaining(["FD-IDN-06"]) }),
    ]);
    expect(x.answer?.body.message.error).toMatchObject({ code: "FD-PROTOCOL-0011", class: "PROTOCOL", reason: "STALE_APPLICATION_STATE", reference: "2", retryable: false });
    expect(x.answer?.body.message.application.version).toBe(2);
    expect(x.participantFindings).toEqual([]); // the app expected exactly this refusal
    expect(Object.values(pair.issuer.state.applications)[0]?.version).toBe(2);
    // Decided again against the current version, it goes through.
    const again = await pair.request("party_submit");
    expect([...again.workbenchFindings, ...again.participantFindings]).toEqual([]);
    expect(again.answer?.body.message.application.version).toBe(3);
  });

  it("an absent applicationVersion is refused the same way, reported once (by the envelope check)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("eligibility_check");
    const x = await pair.request("party_submit", { scenario: { mutate: ["$.fdEnvelope.correlation.applicationVersion=undefined"], expectError: "FD-PROTOCOL-0011" } });
    expect(rules(x.workbenchFindings)).toEqual(["correlation.application-version-guard"]);
    expect(x.answer?.body.message.error).toMatchObject({ code: "FD-PROTOCOL-0011", reference: "2" });
  });

  it("a quoteDigest that is not the current quote's → FD-PRODUCT-0011 (scenario 36)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_read"); // version 7
    const x = await pair.request("application_confirm", { scenario: { wrongDigest: true } });
    const quoteId = Object.values(pair.issuer.state.applications)[0]?.quoteId;
    expect(x.workbenchFindings).toEqual([expect.objectContaining({ rule: "journey.quote-digest", errorCode: "FD-PRODUCT-0011", fieldPath: "/message/quoteDigest", reference: quoteId })]);
    expect(x.answer?.body.message.error).toMatchObject({ code: "FD-PRODUCT-0011", reason: "QUOTE_DIGEST_MISMATCH", fieldPath: "/message/quoteDigest" });
    expect(x.participantFindings).toEqual([]);
  });

  it("an expired quote → FD-PRODUCT-0007, the application moves to QUOTE_EXPIRED, and a re-quote recovers without a restart (scenario 6)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_read"); // version 7, KYC_COMPLETE
    pair.clock.advance(46 * 60 * 1000);
    const x = await pair.request("application_confirm");
    expect(x.workbenchFindings).toEqual([expect.objectContaining({ rule: "journey.quote-expired", errorCode: "FD-PRODUCT-0007" })]);
    expect(x.answer?.body.message.error).toMatchObject({ code: "FD-PRODUCT-0007", reason: "QUOTE_EXPIRED" });
    expect(x.answer?.body.message.application).toMatchObject({ state: "QUOTE_EXPIRED", version: 8 });
    expect(x.participantFindings).toEqual([]); // the refusal is explained: the quote had expired
    // Re-quote with previousQuoteId, re-read, confirm against the new quote.
    const requote = await pair.request("quote_request");
    expect(requote.request.body.message).toMatchObject({ previousQuoteId: expect.any(String), applicationId: expect.any(String) });
    expect(requote.answer?.body.message.quote.previousQuoteId).toBe(requote.request.body.message.previousQuoteId);
    expect([...requote.workbenchFindings, ...requote.participantFindings]).toEqual([]);
    const read = await pair.request("application_read");
    expect(read.answer?.body.message.application).toMatchObject({ state: "KYC_COMPLETE", version: 9, quoteId: requote.answer?.body.message.quote.quoteId });
    const confirm = await pair.request("application_confirm");
    expect([...confirm.workbenchFindings, ...confirm.participantFindings]).toEqual([]);
    expect(confirm.answer?.body.message.application).toMatchObject({ state: "FUNDING_PENDING", version: 10 });
    // The replaced quote's digest is now refused (scenario 36).
    const old = await pair.request("payment_instruct", { scenario: { wrongDigest: true } });
    expect(old.request.body.message.quoteDigest).toEqual(Object.values(pair.app.state.quotes).find((q) => q.quoteId === requote.request.body.message.previousQuoteId)?.termsDigest);
    expect(old.workbenchFindings.map((f) => f.errorCode)).toEqual(["FD-PRODUCT-0011"]);
  });

  it("a second party_submit with a different PAN → FD-PROTOCOL-0012 with a fieldPath; the established value stands (scenario 37)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("party_submit"); // version 3, PAN established
    const x = await pair.request("party_submit", { scenario: { mutate: ['$.message.parties[0].identifiers[0].value="ABCPI9999Z"'], expectError: "FD-PROTOCOL-0012" } });
    expect(x.workbenchFindings).toEqual([
      expect.objectContaining({ rule: "journey.established-field", errorCode: "FD-PROTOCOL-0012", fieldPath: "/message/parties/0/identifiers/0/value" }),
    ]);
    expect(x.answer?.body.message.error).toMatchObject({ code: "FD-PROTOCOL-0012", reason: "DATA_MISMATCH_WITHIN_APPLICATION", fieldPath: "/message/parties/0/identifiers/0/value" });
    expect(x.participantFindings).toEqual([]);
    const held = Object.values(pair.issuer.state.applications)[0];
    expect(held?.established["/parties/PTY-1/identifiers"]).toEqual([{ type: "PAN", value: "ABCPI1234K" }]);
    // The same PAN again is not a conflict.
    const same = await pair.request("party_submit");
    expect([...same.workbenchFindings, ...same.participantFindings]).toEqual([]);
  });

  it("confirmed terms that differ from the quote → FD-PROTOCOL-0012 on the field", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_read");
    const x = await pair.request("application_confirm", { scenario: { mutate: ['$.message.depositTerms.principal.amount="600000.00"'], expectError: "FD-PROTOCOL-0012" } });
    expect(x.workbenchFindings.map((f) => [f.errorCode, f.fieldPath])).toEqual([["FD-PROTOCOL-0012", "/message/depositTerms/principal"]]);
  });

  it("an object held for another investor app is refused as unknown, never served (scenario 52)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("on_deposit_booked");
    const other = { subscriberId: "other.app.example.in", subscriberUri: "https://other.app.example.in/fd/callbacks" };
    const foreign = (body: Json) => applyMutations(body, [`$.context.bap_id="${other.subscriberId}"`, `$.context.bap_uri="${other.subscriberUri}"`]);

    // A GET read: a SYNC NACK, FD-PWB-0005.
    const read = await pair.app.engine.draft(pair.app.state, { action: "deposit_read" });
    const readIn = { body: foreign(read.body), action: "deposit_read", method: "GET", pathParams: read.pathParams };
    const seen = await pair.issuer.engine.observe(pair.issuer.state, readIn);
    expect(seen.findings).toEqual([expect.objectContaining({ rule: "journey.object-owner" })]);
    const nack = await pair.issuer.engine.draft(seen.state, { action: "deposit_read", answering: readIn });
    expect(nack.httpStatus).toBe(200);
    expect(isAcknowledgement(nack.body)).toBe(true);
    expect(nack.body.error).toMatchObject({ code: "FD-PWB-0005", class: "PROTOCOL", reason: "FIELD_CONSTRAINT_VIOLATED", retryable: false });
    expect(JSON.stringify(nack.body)).not.toContain("541216.04");
    expect(schemaErrors("deposit_read", "response", nack.body)).toEqual([]);

    // A guarded request: refused, and no callback can carry another app's application.
    const cancel = await pair.app.engine.draft(pair.app.state, { action: "application_cancel" });
    const cancelIn = { body: foreign(cancel.body), action: "application_cancel", pathParams: cancel.pathParams };
    const seenCancel = await pair.issuer.engine.observe(seen.state, cancelIn);
    expect(rules(seenCancel.findings)).toEqual(["journey.object-owner"]);
    await expect(pair.issuer.engine.draft(seenCancel.state, { action: "on_application_cancel", answering: cancelIn })).rejects.toThrow(/another investor app's/);
  });

  it("an action out of sequence → refused with FD-PWB-0040 (DP-4)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("eligibility_check"); // PARTY_PENDING
    const x = await pair.request("application_confirm");
    expect(x.workbenchFindings).toEqual([expect.objectContaining({ rule: "journey.sequence", errorCode: "FD-PWB-0040", requirementIds: expect.arrayContaining(["DP-4"]) })]);
    expect(x.answer?.body.message.error).toMatchObject({ code: "FD-PWB-0040", fieldPath: "/context/action" });
  });

  it("an eligibility check without a consent naming the issuer is refused (scenario 19)", async () => {
    const pair = await Pair.create();
    await pair.request("quote_request");
    await pair.request("consent_grant", { userInputs: { purposes: ["DEPOSIT_BOOKING"] } });
    await pair.request("application_create");
    // The investor-app engine will not draft it…
    await expect(pair.app.engine.draft(pair.app.state, { action: "eligibility_check" })).rejects.toThrow(/no ELIGIBILITY_CHECK consent/);
    // …so it is sent anyway, citing the DEPOSIT_BOOKING consent:
    const booking = Object.values(pair.app.state.engine.consents)[0]?.consentId;
    const forged = await pair.app.engine.draft(
      { ...pair.app.state, engine: { ...pair.app.state.engine, consents: { X: { consentId: booking as string, purpose: "ELIGIBILITY_CHECK", state: "GRANTED" } } } },
      { action: "eligibility_check" },
    );
    const seen = await pair.issuer.engine.observe(pair.issuer.state, { body: forged.body, action: "eligibility_check", pathParams: forged.pathParams });
    expect(seen.findings).toEqual([expect.objectContaining({ rule: "journey.consent", errorCode: "FD-PWB-0042", fieldPath: "/message/consentId" })]);
  });

  it("a nomination outside the scheme's declaration → its registered code (scenario 40)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("account_link");
    const x = await pair.request("nominee_register", { scenario: { mutate: ['$.message.capture.authenticationMethod="WET_SIGNATURE"'], expectError: "FD-PROTOCOL-0019" } });
    expect(x.workbenchFindings).toEqual([expect.objectContaining({ errorCode: "FD-PROTOCOL-0019", fieldPath: "/message/capture/authenticationMethod" })]);
    const shares = await pair.request("nominee_register", { scenario: { mutate: ["$.message.nominees[1].nomineeAllocationPercent=30"], expectError: "FD-PROTOCOL-0014" } });
    expect(shares.workbenchFindings.map((f) => f.errorCode)).toEqual(["FD-PROTOCOL-0014"]);
    expect(shares.participantFindings).toEqual([]);
  });

  it("a SYNC request it cannot serve → HTTP 200 with a NACK, never a 4xx (scenario 54)", async () => {
    const pair = await Pair.create();
    const x = await pair.request("quote_request", { userInputs: { schemeId: "SCH-NOT-OFFERED" }, scenario: { expectError: "FD-PWB-0005" } });
    expect(x.answer?.httpStatus).toBe(200);
    expect(x.answer?.body).toMatchObject({ message: { ack: { status: "NACK" } }, error: { code: "FD-PWB-0005", fieldPath: "/message/schemeId" } });
    expect(x.answer?.body.fdEnvelope).toBeUndefined();
    expect(x.answer?.body.context).toEqual(x.request.body.context); // echoed verbatim
    expect(schemaErrors("quote_request", "response", x.answer?.body)).toEqual([]);
    // The catalogue registers no code for an unknown object, so the judge (failing closed) flags
    // the workbench code: the spec gap the README records.
    expect(x.participantFindings.map((f) => [f.rule, f.detail])).toEqual([["ack.error-catalogue", "code FD-PWB-0005 is not a registered code"]]);
  });

  it("scenario.expectError drafts a refusal with that code, on a callback and on a SYNC answer", async () => {
    const pair = await Pair.create();
    const sync = await pair.request("quote_request", { answerScenario: { expectError: "FD-PRODUCT-0007", reference: "QT-1" } });
    expect(sync.answer?.body.error).toMatchObject({ code: "FD-PRODUCT-0007", reference: "QT-1" });
    expect(rules(sync.participantFindings)).toEqual(["issuer.unexpected-refusal"]);
    await pair.request("quote_request");
    await pair.request("consent_grant");
    const cb = await pair.request("application_create", { answerScenario: { expectError: "FD-IDENTITY-0011", fieldPath: "/message/application/parties/0/name" } });
    expect(cb.answer?.body.message.error).toMatchObject({ code: "FD-IDENTITY-0011", class: "IDENTITY", fieldPath: "/message/application/parties/0/name" });
    expect(schemaErrors("on_application_create", "request", cb.answer?.body)).toEqual([]);
  });
});

describe("the workbench as investor app judges the issuer", () => {
  it("an issuer that does not increment the version → findings (FD-IDN-06)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create"); // version 1
    const x = await pair.request("eligibility_check", { answerScenario: { mutate: ["$.message.application.version=1", "$.fdEnvelope.correlation.applicationVersion=1"] } });
    expect(rules(x.participantFindings).sort()).toEqual(["issuer.version-increment", "issuer.version-not-incremented"]);
    expect(x.participantFindings.every((f) => f.requirementIds.includes("FD-IDN-06"))).toBe(true);
  });

  it("an issuer that skips a version → finding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const x = await pair.request("eligibility_check", { answerScenario: { mutate: ["$.message.application.version=3", "$.fdEnvelope.correlation.applicationVersion=3"] } });
    expect(rules(x.participantFindings)).toEqual(["issuer.version-increment"]);
  });

  it("a quote whose signature does not verify → finding", async () => {
    const pair = await Pair.create();
    const other = await keypair();
    const forged = Buffer.alloc(64, 7).toString("base64");
    const x = await pair.request("quote_request", { answerScenario: { mutate: [`$.message.quote.signature="${forged}"`] } });
    expect(x.participantFindings).toEqual([expect.objectContaining({ rule: "quote.signature", fieldPath: "/message/quote/signature" })]);

    const wrongKey = await Pair.create({ appKeyLookup: async () => other.publicKey });
    const y = await wrongKey.request("quote_request");
    expect(rules(y.participantFindings)).toEqual(["quote.signature"]);

    const noLookup = await Pair.create({ appKeyLookup: async () => Promise.reject(new Error("registry down")) });
    const z = await noLookup.request("quote_request");
    expect(z.participantFindings[0]?.detail).toMatch(/lookup .* failed: registry down/);
  });

  it("a quote whose binding terms were changed after the digest → the digest does not recompute", async () => {
    const pair = await Pair.create();
    const x = await pair.request("quote_request", { answerScenario: { mutate: ['$.message.quote.interestRate.value="9.00"'] } });
    // The changed rate also breaks the yield and maturity amount, so the arithmetic check fires too.
    expect([...new Set(rules(x.participantFindings))].sort()).toEqual(["quote.arithmetic", "quote.digest"]);
  });

  // A wrong projectedMaturityAmount alone is caught by the normative computation.
  it("a quote whose maturity amount is not the normative computation → quote.arithmetic", async () => {
    const pair = await Pair.create();
    const x = await pair.request("quote_request", { answerScenario: { mutate: ['$.message.quote.projectedMaturityAmount.amount="541216.08"'] } });
    expect(x.participantFindings).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "quote.arithmetic", fieldPath: "/message/quote/projectedMaturityAmount" })]));
  });

  it("a quote valid for less than 30 minutes → finding", async () => {
    const fixtures = defaultFixtures();
    fixtures.issuerDesk.quoteValidity = "PT20M";
    const pair = await Pair.create({ issuerFixtures: fixtures });
    const x = await pair.request("quote_request");
    expect(x.participantFindings).toEqual([expect.objectContaining({ rule: "quote.validity-window", fieldPath: "/message/quote/validTill" })]);
  });

  it("a callback whose inReplyTo names no request the workbench sent → finding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("consent_grant");
    const x = await pair.request("application_create", { answerScenario: { mutate: ['$.fdEnvelope.inReplyTo="00000000-0000-4000-8000-00000000abcd"'] } });
    expect(x.participantFindings).toEqual([expect.objectContaining({ rule: "callback.in-reply-to", fieldPath: "/fdEnvelope/inReplyTo" })]);
  });

  it("FD-PROTOCOL-0011 without the current version in reference → finding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("eligibility_check");
    const x = await pair.request("party_submit", { scenario: { staleVersion: true }, answerScenario: { mutate: ['$.message.error.reference="9"'] } });
    expect(rules(x.participantFindings)).toEqual(["issuer.refusal-reference"]);
  });

  it("a request sent wrong on purpose and accepted anyway → finding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("eligibility_check");
    const x = await pair.request("party_submit", { scenario: { staleVersion: true }, answerScenario: { mutate: ["$.message.error=undefined"] } });
    expect(rules(x.participantFindings)).toContain("issuer.expected-refusal");
  });

  it("a correct request refused → finding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const x = await pair.request("eligibility_check", { answerScenario: { expectError: "FD-PROTOCOL-0012", fieldPath: "/message/identifiers/0/value" } });
    expect(rules(x.participantFindings)).toEqual(["issuer.unexpected-refusal"]);
  });

  it("a repeated request that gets a different answer → finding (scenario 35)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("quote_request");
    const retry = await pair.app.engine.draft(pair.app.state, { action: "quote_request", scenario: { retry: true } });
    pair.app.state = pair.app.engine.sent(retry.state, { action: "quote_request", body: retry.body });
    // An issuer that prices the repeat afresh instead of replaying the original answer:
    const fresh = await pair.issuer.engine.observe(pair.issuer.engine.initialState(), { body: retry.body, action: "quote_request" });
    const answer = await pair.issuer.engine.draft(fresh.state, { action: "quote_request", answering: { body: retry.body, action: "quote_request" } });
    const judged = await pair.app.engine.observe(pair.app.state, { body: answer.body, action: "quote_request", httpStatus: 200 });
    expect(rules(judged.findings)).toContain("issuer.replay-response");
    // The original answer, replayed, is fine.
    const original = pair.issuer.state.engine.messages.find((m) => m.action === "quote_request" && m.direction === "out")?.body;
    const replayed = await pair.app.engine.observe(pair.app.state, { body: original, action: "quote_request", httpStatus: 200 });
    expect(replayed.findings).toEqual([]);
  });

  it("a deposit not booked on the quoted terms → finding (the binding guarantee)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("payment_report");
    const x = await pair.webhook("on_deposit_booked", {}, { mutate: ['$.message.deposit.rate.value="7.00"', '$.message.deposit.maturityAmount.amount="539000.00"'] });
    expect(x.findings.map((f) => [f.rule, f.fieldPath])).toEqual([
      ["deposit.quoted-terms", "/message/deposit/rate"],
      ["deposit.quoted-terms", "/message/deposit/maturityAmount"],
    ]);
  });

  it("an identifier value in a response → finding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("eligibility_check");
    const x = await pair.request("party_submit", { answerScenario: { mutate: ['$.message.application.parties[0].identifiers[0]={"type":"PAN","value":"ABCPI1234K"}'] } });
    expect(rules(x.participantFindings)).toContain("issuer.identifier-masked");
  });

  it("callbacks out of order are harmless: the highest version is kept (scenario 38)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("kyc_initiate"); // version 4
    const issuer = pair.issuer.engine;
    const kyc = await issuer.draft(pair.issuer.state, { action: "on_kyc_status" });
    let issuerState = issuer.sent(kyc.state, { action: "on_kyc_status", body: kyc.body });
    const action = await issuer.draft(issuerState, { action: "on_action_required" });
    issuerState = issuer.sent(action.state, { action: "on_action_required", body: action.body });
    expect(kyc.body.message.application.version).toBe(5);
    expect(action.body.message.application.version).toBe(6);
    const later = await pair.app.engine.observe(pair.app.state, { body: action.body, action: "on_action_required" });
    const earlier = await pair.app.engine.observe(stored(later.state), { body: kyc.body, action: "on_kyc_status" });
    expect([...later.findings, ...earlier.findings]).toEqual([]);
    expect(Object.values(earlier.state.applications)[0]).toMatchObject({ version: 6, state: "ACTION_REQUIRED" });
  });

  it("a message on another transaction, or addressed to someone else → finding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("consent_grant");
    const x = await pair.request("application_create", { answerScenario: { mutate: ['$.context.transaction_id="00000000-0000-4000-8000-0000000000ff"', '$.context.bap_id="someone.else.in"'] } });
    expect(rules(x.participantFindings).sort()).toEqual(["context.addressing", "context.transaction"]);
  });
});

describe("direction and the route table", () => {
  it("a participant sending an action its role does not send → finding, and it is not processed (scenario 56)", async () => {
    const keys = await keypair();
    const issuer = createEngine({ spec: SPEC, identity: { subscriberId: "fd.examplebank.in", subscriberUri: "https://fd.examplebank.in/fd/v0.1", signingPrivateKey: keys.seed, uniqueKeyId: "k" }, role: "DEPOSIT_ISSUER" });
    const body = { context: { action: "on_grievance_status" }, fdEnvelope: {}, message: {} };
    const seen = await issuer.observe(issuer.initialState(), { body, action: "on_grievance_status" });
    expect(rules(seen.findings)).toContain("direction.sender");
    const unknown = await issuer.observe(issuer.initialState(), { body, action: "not_an_action" });
    expect(rules(unknown.findings)).toEqual(["route.unknown"]);
    void APP;
  });
});

describe("every established field holds (FD-IDN-06, ESTABLISHED_FIELDS)", () => {
  const conflict = (x: { workbenchFindings: Finding[] }) => x.workbenchFindings.map((f) => [f.errorCode, f.fieldPath]);

  it("covers every row of the table", () => {
    expect(ESTABLISHED_FIELDS.flatMap((row) => row.fields)).toEqual([
      "/depositTerms/principal",
      "/depositTerms/tenure",
      "/depositTerms/payoutFrequency",
      "/quoteId",
      "/quoteDigest",
      "/parties/{partyId}/identifiers",
      "/parties/{partyId}/name",
      "/parties/{partyId}/dateOfBirth",
      "/parties/{holder}/role",
      "/parties/{holder}/entityClass",
      "/parties/{holder}/residencyStatus",
      "/fundingAccount",
    ]);
  });

  it("deposit terms and the quote: established when the quote is issued, changed only by a re-quote", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_read");
    for (const [path, value, field] of [
      ["$.message.depositTerms.tenure", '{"duration":2,"unit":"YEAR"}', "/message/depositTerms/tenure"],
      ["$.message.depositTerms.payoutFrequency", '"QUARTERLY"', "/message/depositTerms/payoutFrequency"],
      ["$.message.quoteId", '"QT-ANOTHER"', "/message/quoteId"],
    ] as const) {
      const x = await pair.request("application_confirm", { scenario: { mutate: [`${path}=${value}`], expectError: "FD-PROTOCOL-0012" } });
      expect(conflict(x)).toEqual([["FD-PROTOCOL-0012", field]]);
    }
    // At creation, against the quote itself.
    const fresh = await Pair.create();
    await fresh.bookUntil("consent_grant");
    const create = await fresh.request("application_create", { scenario: { mutate: ['$.message.application.depositTerms.principal.amount="400000.00"'], expectError: "FD-PROTOCOL-0012" } });
    expect(conflict(create)).toEqual([["FD-PROTOCOL-0012", "/message/application/depositTerms/principal"]]);
    // The payment amount is the established principal.
    await pair.request("application_confirm");
    const pay = await pair.request("payment_instruct", { scenario: { mutate: ['$.message.paymentInstruction.amount.amount="499999.00"'], expectError: "FD-PROTOCOL-0012" } });
    expect(conflict(pay)).toEqual([["FD-PROTOCOL-0012", "/message/paymentInstruction/amount"]]);
  });

  it("the holder's role, entity class and residency: established when eligibility completes, never changed", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("eligibility_check");
    const x = await pair.request("party_submit", { scenario: { mutate: ['$.message.parties[0].residencyStatus="NON_RESIDENT"'], expectError: "FD-PROTOCOL-0012" } });
    expect(conflict(x)).toEqual([["FD-PROTOCOL-0012", "/message/parties/0/residencyStatus"]]);
  });

  it("name and date of birth: established by a completed KYC, changed only through an ActionRequired naming the field", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("on_kyc_status"); // KYC_COMPLETE: name and dateOfBirth established
    const raised = await pair.webhook("on_action_required", {
      actionRequired: [{ actionType: "ADDITIONAL_DATA", description: "Correct the name as on the PAN.", obligedParty: "A-01 investor", deadline: "2026-09-18T10:00:00.000+05:30", fieldPath: "/message/parties/0/name" }],
    });
    expect(raised.findings).toEqual([]);
    const dob = await pair.request("party_submit", { scenario: { mutate: ['$.message.parties[0].dateOfBirth="1964-03-12"'], expectError: "FD-PROTOCOL-0012" } });
    expect(conflict(dob)).toEqual([["FD-PROTOCOL-0012", "/message/parties/0/dateOfBirth"]]);
    const name = await pair.request("party_submit", { userInputs: { isCorrection: true }, scenario: { mutate: ['$.message.parties[0].name="Kamala S Iyer"'] } });
    expect([...name.workbenchFindings, ...name.participantFindings]).toEqual([]);
    expect(Object.values(pair.issuer.state.applications)[0]?.established["/parties/PTY-1/name"]).toBe("Kamala S Iyer");
  });

  it("the funding account: established when verification succeeds, changed only after VERIFY_ACCOUNT", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("account_link");
    const other = '{"accountDataType":"ACCOUNT","accountNumber":"50100099990000","ifsc":"EXMP0000123","accountHolderName":"Kamala Iyer"}';
    const x = await pair.request("account_link", { scenario: { mutate: [`$.message.account=${other}`], expectError: "FD-PROTOCOL-0012" } });
    expect(conflict(x)).toEqual([["FD-PROTOCOL-0012", "/message/account"]]);
    await pair.webhook("on_action_required", { actionRequired: [{ actionType: "VERIFY_ACCOUNT", description: "Verify another account.", obligedParty: "A-01 investor", deadline: "2026-09-18T10:00:00.000+05:30" }] });
    const y = await pair.request("account_link", { scenario: { mutate: [`$.message.account=${other}`] } });
    expect([...y.workbenchFindings, ...y.participantFindings]).toEqual([]);
  });
});

describe("the correlation chain", () => {
  it("a request naming a quote other than its application's → finding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const x = await pair.request("eligibility_check", { scenario: { mutate: ['$.fdEnvelope.correlation.quoteId="QT-ELSEWHERE"'] } });
    expect(x.workbenchFindings).toEqual([expect.objectContaining({ rule: "journey.correlation", fieldPath: "/fdEnvelope/correlation/quoteId" })]);
  });

  it("a callback naming another application, or a deposit other than the one it carries → finding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const x = await pair.request("eligibility_check", { answerScenario: { mutate: ['$.fdEnvelope.correlation.applicationId="APP-OTHER"'] } });
    expect(rules(x.participantFindings)).toContain("journey.correlation");
    const booked = await Pair.create();
    await booked.bookUntil("payment_report");
    const y = await booked.webhook("on_deposit_booked", {}, { mutate: ['$.fdEnvelope.correlation.depositId="FD-OTHER"'] });
    expect(y.findings.map((f) => [f.rule, f.fieldPath])).toEqual([["journey.correlation", "/fdEnvelope/correlation/depositId"]]);
  });
});
