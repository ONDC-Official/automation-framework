/**
 * The drafts the booking journey does not reach, each validated against the spec's schema by
 * the harness and judged by the other engine.
 */
import { describe, expect, it } from "vitest";
import { Pair } from "./journey.js";
import { schemaErrors } from "./schema.js";

const clean = (x: { workbenchFindings: unknown[]; participantFindings: unknown[] }) => [...x.workbenchFindings, ...x.participantFindings];

describe("drafts beyond the main journey", () => {
  it("SYNC reads: quote_read, payment_read, kyc_status_read", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("payment_instruct");
    const quote = await pair.request("quote_read");
    expect(clean(quote)).toEqual([]);
    expect(quote.answer?.body.message.quote).toEqual(Object.values(pair.issuer.state.quotes)[0]?.quote);
    const payment = await pair.request("payment_read");
    expect(clean(payment)).toEqual([]);
    expect(payment.answer?.body.message).toMatchObject({ paymentInstruction: { state: "PENDING" }, refunds: [] });
    const kyc = await pair.request("kyc_status_read");
    expect(clean(kyc)).toEqual([]);
    expect(kyc.request.pathParams).toEqual({ issuerSubscriberId: "fd.examplebank.in" });
    expect(kyc.answer?.body.message.kycStanding).toMatchObject({ issuerSubscriberId: "fd.examplebank.in", kycRecord: "NOT_HELD", vkycSequencing: "AFTER_FUNDING" });
  });

  it("a no-nominee declaration, and its acknowledgement at booking", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("account_link");
    const x = await pair.request("nominee_register", { userInputs: { noNominee: true } });
    expect(clean(x)).toEqual([]);
    expect(x.answer?.body.message.application.noNomineeDeclaration).toBeDefined();
    expect(x.answer?.body.message.application.nomination).toBeUndefined();
    for (const step of ["application_confirm", "payment_instruct"]) expect(clean(await pair.request(step))).toEqual([]);
    expect((await pair.webhook("on_payment_status")).findings).toEqual([]);
    const booked = await pair.webhook("on_deposit_booked");
    expect(booked.draft.body.message.nomineeAcknowledgement).toMatchObject({ acknowledged: true, noNomineeDeclaration: expect.any(Object) });
    expect(booked.draft.body.message.deposit.noNomineeDeclaration).toBeDefined();
  });

  it("a CKYC assertion, accepted on on_kyc_assertion_submit", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("party_submit");
    const x = await pair.request("kyc_assertion_submit");
    expect(clean(x)).toEqual([]);
    expect(x.answer?.body.message.application).toMatchObject({ state: "KYC_COMPLETE", version: 4 });
  });

  it("cancellation, before funding", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const x = await pair.request("application_cancel");
    expect(clean(x)).toEqual([]);
    expect(x.answer?.body.message.application).toMatchObject({ state: "CANCELLED", version: 2 });
    expect(x.answer?.body.message.application.obligedParty).toBeUndefined();
  });

  it("the issuer's own changes: action required, a state change, a failed payment", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("kyc_initiate");
    const action = await pair.webhook("on_action_required");
    expect(action.findings).toEqual([]);
    expect(action.draft.body.message.application).toMatchObject({ state: "ACTION_REQUIRED", version: 5, obligedParty: "A-01 investor" });
    const corrected = await pair.request("party_submit", { userInputs: { isCorrection: true } });
    expect(clean(corrected)).toEqual([]);
    expect(corrected.answer?.body.message.application).toMatchObject({ state: "KYC_PENDING", version: 6 });
    expect(corrected.answer?.body.message.application.actionRequired).toBeUndefined();

    const rejected = await pair.webhook("on_application_state_change", { state: "REJECTED", rejectionCode: "FD-IDENTITY-0011", fieldPath: "/message/parties/0/dateOfBirth" });
    expect(rejected.findings).toEqual([]);
    expect(rejected.draft.body.message.application).toMatchObject({ state: "REJECTED", rejection: { code: "FD-IDENTITY-0011", fieldPath: "/message/parties/0/dateOfBirth" } });
    await expect(pair.request("account_link")).resolves.toMatchObject({ workbenchFindings: [expect.objectContaining({ rule: "journey.sequence" })] });
  });

  it("a failed payment leaves the application awaiting funding, with no deposit (scenario 10)", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("payment_instruct");
    const failed = await pair.webhook("on_payment_status", { paymentState: "FAILED" });
    expect(failed.findings).toEqual([]);
    expect(failed.draft.body.message).toMatchObject({ paymentInstruction: { state: "FAILED", failureCode: "U30" }, application: { state: "FUNDING_PENDING" } });
    await expect(pair.webhook("on_deposit_booked")).rejects.toThrow(/cannot be drafted while application .* is FUNDING_PENDING/);
  });

  it("refuses to draft out of order, unless the scenario forces it", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("nominee_register");
    await expect(pair.webhook("on_deposit_booked")).rejects.toThrow(/outOfOrder/);
    const forced = await pair.issuer.engine.draft(pair.issuer.state, { action: "on_deposit_booked", scenario: { outOfOrder: true } });
    expect(schemaErrors("on_deposit_booked", "request", forced.body)).toEqual([]);
  });

  it("an investor app that cannot draft a step says why", async () => {
    const pair = await Pair.create();
    await expect(pair.app.engine.draft(pair.app.state, { action: "application_create" })).rejects.toThrow(/no quote has been received/);
    await expect(pair.app.engine.draft(pair.app.state, { action: "on_application_create" })).rejects.toThrow(/does not send on_application_create/);
    await expect(pair.issuer.engine.draft(pair.issuer.state, { action: "quote_request" })).rejects.toThrow(/needs the request it answers/);
  });
});
