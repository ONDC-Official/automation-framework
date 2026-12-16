import { describe, expect, it } from "vitest";
import { createEngine, type Json } from "../src/index.js";
import { example, SPEC, TABLE } from "./helpers.js";
import { BANK, BOOKING_JOURNEY, Clock, keypair, Pair, stored, uuids } from "./journey.js";

describe("the booking journey, two-sided: the workbench as issuer, an engine as the investor app", () => {
  it("runs from quote to booked deposit with no finding on either side, every message schema-valid", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("deposit_read");
    expect(pair.issuer.state.engine.findings).toEqual([]);
    expect(pair.app.state.engine.findings).toEqual([]);

    // Both sides hold the same application, at the same version: one change per step, 1 → 12.
    const [issuerApp] = Object.values(pair.issuer.state.applications);
    const [appApp] = Object.values(pair.app.state.applications);
    expect(issuerApp).toMatchObject({ version: 12, state: "BOOKED" });
    expect(appApp).toMatchObject({ version: 12, state: "BOOKED", applicationId: issuerApp?.applicationId });
    const versions = pair.app.state.engine.messages.filter((m) => m.direction === "in" && m.leg === "request").map((m) => m.applicationVersion);
    expect(versions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    // The quote is held as received, and the deposit is booked on it (Phase 1: the figures agree).
    const [quote] = Object.values(pair.app.state.quotes);
    const received = pair.app.state.engine.messages.find((m) => m.action === "quote_request" && m.direction === "in")?.body as Json;
    expect(quote?.quote).toEqual(received.message.quote);
    const q = quote?.quote as Json;
    expect(q).toMatchObject({ requestedAmount: { amount: "500000.00" }, projectedMaturityAmount: { amount: "541216.04" }, interestRate: { value: "8.00" }, effectiveYield: { value: "8.24" } });
    expect(Date.parse(q.validTill) - Date.parse(q.validFrom)).toBe(45 * 60 * 1000);
    const [deposit] = Object.values(pair.app.state.deposits);
    expect(deposit?.snapshot).toMatchObject({
      principal: q.requestedAmount,
      maturityAmount: q.projectedMaturityAmount,
      maturityDate: q.projectedMaturityDate,
      rate: q.interestRate,
      quoteId: q.quoteId,
      quoteDigest: q.termsDigest,
      prematureWithdrawalTerms: q.prematureWithdrawalTerms,
    });
    expect(Object.values(pair.issuer.state.deposits)[0]?.snapshot).toEqual(deposit?.snapshot);
  });

  it("keeps a replay entry per request, and replayFor returns the callback sent for it", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const create = pair.app.state.engine.messages.find((m) => m.action === "application_create" && m.direction === "out");
    const callback = pair.issuer.engine.replayFor(pair.issuer.state, create?.messageId as string);
    expect(callback?.action).toBe("on_application_create");
    expect(callback?.body).toEqual(pair.app.state.engine.messages.find((m) => m.action === "on_application_create")?.body);
    // A SYNC request's entry holds its answer; replayFor returns callbacks only.
    const quoteEntry = Object.values(pair.issuer.state.replay).find((e) => e.action === "quote_request");
    expect(quoteEntry?.response).toMatchObject({ message: { quote: { quoteId: expect.any(String) } } });
    expect(pair.issuer.engine.replayFor(pair.issuer.state, quoteEntry?.messageId as string)).toBeUndefined();
    expect(pair.issuer.engine.replayFor(pair.issuer.state, "00000000-0000-4000-8000-00000000ffff")).toBeUndefined();
  });

  it("takes the existing-customer shortcut: ETB confirmed, then straight to confirmation and funding", async () => {
    const pair = await Pair.create();
    for (const step of ["quote_request", "consent_grant", "application_create"]) {
      const x = await pair.request(step);
      expect([...x.workbenchFindings, ...x.participantFindings]).toEqual([]);
    }
    const etb = await pair.request("eligibility_check", { answerInputs: { eligibilityStatus: "ETB_CONFIRMED" } });
    expect([...etb.workbenchFindings, ...etb.participantFindings]).toEqual([]);
    expect(etb.answer?.body.message).toMatchObject({ eligibility: { status: "ETB_CONFIRMED", prefillAvailable: true }, application: { state: "KYC_COMPLETE", version: 2 } });
    for (const step of ["application_confirm", "payment_instruct"]) {
      const x = await pair.request(step);
      expect([...x.workbenchFindings, ...x.participantFindings], step).toEqual([]);
    }
    expect((await pair.webhook("on_payment_status")).findings).toEqual([]);
    const booked = await pair.webhook("on_deposit_booked");
    expect(booked.findings).toEqual([]);
    expect(booked.draft.body.message.nomineeAcknowledgement).toMatchObject({ acknowledged: false });
    expect(Object.values(pair.app.state.applications)[0]).toMatchObject({ state: "BOOKED", version: 6 });
  });

  it("prices the GENERAL bucket, with the maturity amount by the normative computation (Compounding)", async () => {
    const pair = await Pair.create();
    const x = await pair.request("quote_request", {
      userInputs: {
        customerCategory: "GENERAL",
        depositTerms: {
          principal: { amount: "250000.00", currency: "INR", minorUnits: 2 },
          tenure: { duration: 1, unit: "YEAR" },
          payoutFrequency: "CUMULATIVE",
          maturityInstruction: { instruction: "CREDIT_TO_LINKED_ACCOUNT" },
        },
      },
    });
    expect([...x.workbenchFindings, ...x.participantFindings]).toEqual([]);
    expect(x.answer?.body.message.quote).toMatchObject({
      customerCategory: "GENERAL",
      interestRate: { value: "7.50" },
      effectiveYield: { value: "7.71" },
      requestedAmount: { amount: "250000.00" },
      projectedMaturityAmount: { amount: "269283.96" },
      projectedMaturityDate: "2027-09-18",
    });
  });

  it("re-homes the fixtures' issuer to the workbench's own identity", async () => {
    const keys = await keypair();
    const clock = new Clock();
    const uuid = uuids();
    const issuer = createEngine({
      spec: SPEC,
      routes: TABLE,
      identity: { subscriberId: "issuer.workbench.ondc.org", subscriberUri: "https://workbench.ondc.org/issuer", signingPrivateKey: keys.seed, uniqueKeyId: "wb-1" },
      role: "DEPOSIT_ISSUER",
      clock: clock.now,
      uuid,
    });
    expect(issuer.fixtures.schemes[0]?.issuerSubscriberId).toBe("issuer.workbench.ondc.org");
    const app = createEngine({
      spec: SPEC,
      identity: { subscriberId: "fd.exampledistributor.in", subscriberUri: "https://fd.exampledistributor.in/fd/v0.1/callbacks" },
      role: "INVESTOR_APP",
      clock: clock.now,
      uuid,
      counterparty: { subscriberId: "issuer.workbench.ondc.org", subscriberUri: "https://workbench.ondc.org/issuer" },
      keyLookup: async () => keys.publicKey,
    });
    const request = await app.draft(app.initialState(), { action: "quote_request" });
    const appState = app.sent(request.state, { action: "quote_request", body: request.body });
    const inbound = { body: request.body, action: "quote_request" };
    const seen = await issuer.observe(issuer.initialState(), inbound);
    expect(seen.findings).toEqual([]);
    const answer = await issuer.draft(seen.state, { action: "quote_request", answering: inbound });
    expect(answer.body.message.quote).toMatchObject({ issuerSubscriberId: "issuer.workbench.ondc.org", signatureKeyId: "issuer.workbench.ondc.org|wb-1|ed25519" });
    const judged = await app.observe(appState, { body: answer.body, action: "quote_request", httpStatus: 200 });
    expect(judged.findings).toEqual([]);
  });

  it("answers a SYNC POST with the request's message_id, and a GET with a fresh one", async () => {
    const pair = await Pair.create();
    const quote = await pair.request("quote_request");
    expect(quote.answer?.body.context.message_id).toBe(quote.request.body.context.message_id);
    expect(quote.answer?.body.fdEnvelope.inReplyTo).toBe(quote.request.body.context.message_id);
    await pair.bookUntil("application_create");
    const read = await pair.request("application_read");
    expect(read.answer?.body.context.message_id).not.toBe(read.request.body.context.message_id);
    expect(read.answer?.body.fdEnvelope.inReplyTo).toBeUndefined();
    expect(read.answer?.body.fdEnvelope).toMatchObject({ payloadVersion: "1.0", originatorRole: "DEPOSIT_ISSUER", mode: "SYNC" });
    expect(read.answer?.body.context.version).toBe("0.1.4");
    expect([...read.workbenchFindings, ...read.participantFindings]).toEqual([]);
  });

  it("survives every state being stored and read back between calls (the harness does it at each step)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("deposit_read");
    expect(stored(pair.issuer.state)).toEqual(pair.issuer.state);
    expect(BOOKING_JOURNEY).toHaveLength(16);
  });
});

describe("idempotency: a repeated message_id replays, before any other rule (scenario 35)", () => {
  it("replays an identical retry, and the redelivered callback is harmless", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const original = pair.app.state.engine.messages.find((m) => m.action === "application_create" && m.direction === "out");
    const retry = await pair.app.engine.draft(pair.app.state, { action: "application_create", scenario: { retry: true } });
    expect(retry.body).toEqual(original?.body);
    pair.app.state = pair.app.engine.sent(retry.state, { action: "application_create", body: retry.body });
    expect(pair.app.state.engine.messages.at(-1)?.replayOf).toBe(original?.seq);

    const seen = await pair.issuer.engine.observe(pair.issuer.state, { body: retry.body, action: "application_create" });
    expect(seen.replayOf).toBe(original?.messageId);
    expect(seen.findings).toEqual([]);
    expect(Object.values(seen.state.applications)).toHaveLength(1);
    // The playground re-sends the stored callback unchanged (§6), recorded as a replay.
    const resend = pair.issuer.engine.replayFor(seen.state, original?.messageId as string);
    const issuerState = pair.issuer.engine.sent(seen.state, { action: resend?.action as string, body: resend?.body, pathParams: resend?.pathParams ?? {}, replay: true });
    expect(issuerState.engine.messages.at(-1)?.replayOf).toBeDefined();
    expect(issuerState.applications).toEqual(seen.state.applications);
    const judged = await pair.app.engine.observe(pair.app.state, { body: resend?.body, action: "on_application_create" });
    expect(judged.replayOf).toBe(resend?.body.context.message_id);
    expect(judged.findings).toEqual([]);
  });

  it("replays a guarded request decided against an old version, never a stale-state error", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("party_submit"); // the application is now at version 3; eligibility_check was decided at 1
    const retry = await pair.app.engine.draft(pair.app.state, { action: "eligibility_check", scenario: { retry: true } });
    const seen = await pair.issuer.engine.observe(pair.issuer.state, { body: retry.body, action: "eligibility_check", pathParams: retry.pathParams });
    expect(seen.replayOf).toBe(retry.messageId);
    expect(seen.findings).toEqual([]);
  });

  it("refuses the same message_id with a different body as not a replay", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("consent_grant");
    const reused = await pair.app.engine.draft(pair.app.state, { action: "consent_grant", scenario: { retry: true, mutate: ['$.message.consents[0].purpose="SERVICING"'] } });
    const seen = await pair.issuer.engine.observe(pair.issuer.state, { body: reused.body, action: "consent_grant" });
    expect(seen.replayOf).toBeUndefined();
    expect(seen.findings.map((f) => f.rule)).toEqual(["idempotency.message-id-reused"]);
    expect(seen.findings[0]?.requirementIds).toContain("DP-13");
  });

  it("takes on_deposit_booked five times and ends with one deposit (scenario 12)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("on_deposit_booked");
    const booked = pair.issuer.state.engine.messages.find((m) => m.action === "on_deposit_booked");
    for (let i = 0; i < 5; i++) {
      const again = await pair.issuer.engine.draft(pair.issuer.state, { action: "on_deposit_booked", scenario: { retry: true } });
      expect(again.body).toEqual(booked?.body);
      pair.issuer.state = pair.issuer.engine.sent(again.state, { action: "on_deposit_booked", body: again.body });
      const judged = await pair.app.engine.observe(pair.app.state, { body: again.body, action: "on_deposit_booked" });
      expect(judged.replayOf).toBe(again.messageId);
      expect(judged.findings).toEqual([]);
      pair.app.state = judged.state;
    }
    expect(Object.keys(pair.app.state.deposits)).toHaveLength(1);
    expect(Object.keys(pair.issuer.state.deposits)).toHaveLength(1);
  });
});

describe("the worked examples, observed", () => {
  it("holds the spec's QuoteResponse as received; its signature is a placeholder, so it is a finding", async () => {
    const app = createEngine({
      spec: SPEC,
      identity: { subscriberId: "fd.exampledistributor.in", subscriberUri: "https://fd.exampledistributor.in/fd/v0.1/callbacks" },
      role: "INVESTOR_APP",
      keyLookup: async () => (await keypair()).publicKey,
      counterparty: BANK,
      clock: () => new Date("2026-09-17T04:48:31Z"),
    });
    const state = app.sent(app.initialState(), { action: "quote_request", body: example("QuoteRequest") });
    const judged = await app.observe(state, { body: example("QuoteResponse"), action: "quote_request", httpStatus: 200 });
    expect(judged.findings.map((f) => f.rule)).toEqual(["quote.signature"]);
    expect(judged.state.quotes["QT-EXBANK-77120031"]?.quote).toEqual(example("QuoteResponse").message.quote);
  });
});
