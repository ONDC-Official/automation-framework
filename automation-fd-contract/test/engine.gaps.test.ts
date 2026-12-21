/**
 * The booking-scope actions no M6 flow ran: an issuer-raised ActionRequired and its correction
 * (scenario 8), the refund after a breached VKYC window (scenario 11), cancellation after funding
 * with its refund (scenario 101), and consent withdrawal (scenario 102). Each runs two-sided —
 * one engine as the issuer, one as the investor app, every message schema-validated and every
 * state stored and read back — and each judge is shown catching the defect it exists for.
 */
import { describe, expect, it } from "vitest";
import { businessDayDeadline, type Finding, type Json } from "../src/index.js";
import { Pair, stored } from "./journey.js";

const rules = (findings: Finding[]) => [...new Set(findings.map((f) => f.rule))];
const both = (x: { workbenchFindings: Finding[]; participantFindings: Finding[] }) => [...x.workbenchFindings, ...x.participantFindings];

/** The booking up to the realised payment: application FUNDED. */
async function funded(): Promise<Pair> {
  const pair = await Pair.create();
  await pair.bookUntil("payment_report");
  return pair;
}

/** Funded, then VKYC outstanding: VERIFICATION_PENDING and COMPLETE_VKYC. */
async function vkycPending(): Promise<Pair> {
  const pair = await funded();
  const pending = await pair.webhook("on_application_state_change", { state: "VERIFICATION_PENDING" });
  expect(pending.findings).toEqual([]);
  const action = await pair.webhook("on_action_required");
  expect(action.findings).toEqual([]);
  return pair;
}

describe("scenario 8: a document rejected, corrected without a reset (investor app under test)", () => {
  it("RESUBMIT_DOCUMENT stalls the application; the correction says isCorrection and the journey books on the same application", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("kyc_initiate"); // version 4, KYC_PENDING
    const raised = await pair.webhook("on_action_required");
    expect(raised.findings).toEqual([]);
    expect(raised.draft.body.message.actionRequired).toEqual([expect.objectContaining({ actionType: "RESUBMIT_DOCUMENT", documentType: "ADDRESS_PROOF", reference: expect.any(String), fieldPath: "/message/parties/0/address/0" })]);
    expect(raised.draft.body.message.application).toMatchObject({ state: "ACTION_REQUIRED", version: 5, obligedParty: "A-01 investor" });

    const correction = await pair.request("party_submit");
    expect(correction.request.body.message.isCorrection).toBe(true);
    expect(correction.request.body.fdEnvelope.correlation.applicationVersion).toBe(5);
    expect(both(correction)).toEqual([]);
    expect(correction.answer?.body.message.application).toMatchObject({ state: "KYC_PENDING", version: 6 });
    expect(correction.answer?.body.message.application.actionRequired).toBeUndefined();

    // The journey goes on from where it stalled: KYC completes and the deposit is booked.
    expect((await pair.webhook("on_kyc_status")).findings).toEqual([]);
    for (const step of ["account_link", "nominee_register", "application_confirm", "payment_instruct"]) expect(both(await pair.request(step)), step).toEqual([]);
    expect((await pair.webhook("on_payment_status")).findings).toEqual([]);
    const booked = await pair.webhook("on_deposit_booked");
    expect(booked.findings).toEqual([]);
    expect(booked.draft.body.message.application.applicationId).toBe(raised.draft.body.message.application.applicationId);
    expect(both(await pair.request("application_read"))).toEqual([]);
  });

  it("a correction that does not say isCorrection is a finding against the app", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("kyc_initiate");
    await pair.webhook("on_action_required");
    const x = await pair.request("party_submit", { userInputs: { isCorrection: false } });
    expect(rules(x.workbenchFindings)).toEqual(["journey.correction"]);
    expect(x.workbenchFindings[0]).toMatchObject({ fieldPath: "/message/isCorrection", requirementIds: expect.arrayContaining(["FD-STA-01"]) });
  });

  it("isCorrection with no action open is a finding too", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("eligibility_check");
    const x = await pair.request("party_submit", { userInputs: { isCorrection: true } });
    expect(rules(x.workbenchFindings)).toEqual(["journey.correction"]);
  });
});

describe("scenario 11: payment realised, VKYC window breached, refunded (investor app under test)", () => {
  it("VERIFICATION_PENDING, COMPLETE_VKYC, REFUND_PENDING, the refund initiated, read back and completed", async () => {
    const pair = await funded();
    const pending = await pair.webhook("on_application_state_change", { state: "VERIFICATION_PENDING" });
    const app = pending.draft.body.message.application;
    expect(app).toMatchObject({ state: "VERIFICATION_PENDING", obligedParty: "A-01 investor", slaDeadline: expect.any(String) });
    expect(app.stageStatus).toContainEqual(expect.objectContaining({ stage: "VKYC", status: "PENDING", obligedParty: "A-01 investor" }));

    const action = await pair.webhook("on_action_required");
    expect(action.findings).toEqual([]);
    expect(action.draft.body.message.actionRequired).toEqual([expect.objectContaining({ actionType: "COMPLETE_VKYC", actionUrl: expect.any(String), obligedParty: "A-01 investor" })]);
    expect(action.draft.body.message.application).toMatchObject({ state: "VERIFICATION_PENDING", version: app.version + 1 });

    const lapsed = await pair.webhook("on_application_state_change", { state: "REFUND_PENDING" });
    expect(lapsed.findings).toEqual([]);
    expect(lapsed.draft.body.message.application).toMatchObject({ state: "REFUND_PENDING", obligedParty: "N-02 DEPOSIT_ISSUER" });
    expect(lapsed.draft.body.message.application.actionRequired).toBeUndefined();
    expect(lapsed.draft.body.message.application.stageStatus).toContainEqual(expect.objectContaining({ stage: "VKYC", status: "FAILED" }));

    const initiated = await pair.webhook("on_refund_status");
    expect(initiated.findings).toEqual([]);
    const refund = initiated.draft.body.message.refund;
    expect(refund).toMatchObject({ trigger: "VKYC_WINDOW_LAPSED", state: "INITIATED", obligedParty: "N-02 DEPOSIT_ISSUER", amount: { amount: "500000.00" }, destinationAccount: { accountDataType: "VPA", vpa: "kamala@examplepsp" } });
    expect(initiated.draft.body.fdEnvelope.correlation.refundId).toBe(refund.refundId);
    // T+1 business day from the lapse.
    expect(Date.parse(refund.slaDeadline)).toBeLessThan(businessDayDeadline(pair.clock.now(), 1));

    const read = await pair.request("payment_read");
    expect(both(read)).toEqual([]);
    expect(read.answer?.body.message.refunds).toEqual([expect.objectContaining({ refundId: refund.refundId, state: "INITIATED" })]);

    const completed = await pair.webhook("on_refund_status");
    expect(completed.findings).toEqual([]);
    expect(completed.draft.body.message.refund).toMatchObject({ state: "COMPLETED", completedAt: expect.any(String), providerReference: expect.any(String) });
    expect(completed.draft.body.message.application).toMatchObject({ state: "REFUNDED" });
    expect(completed.draft.body.message.application.obligedParty).toBeUndefined();
    // A refund never moves back.
    await expect(pair.webhook("on_refund_status", { refundState: "INITIATED" })).rejects.toThrow(/cannot be drafted while application .* is REFUNDED|cannot move/);
  });

  it("an app that NACKs on_refund_status is a finding", async () => {
    const pair = await funded();
    await pair.webhook("on_application_state_change", { state: "VERIFICATION_PENDING" });
    await pair.webhook("on_application_state_change", { state: "REFUND_PENDING" });
    const pushed = await pair.webhook("on_refund_status");
    const nack: Json = {
      context: structuredClone(pushed.draft.body.context),
      message: { ack: { status: "NACK" } },
      error: { code: "FD-HARNESS-0001", class: "PROTOCOL", message: "unknown webhook", obligedParty: "N-02 DEPOSIT_ISSUER", retryable: false },
    };
    const seen = await pair.issuer.engine.observe(pair.issuer.state, { body: nack, action: "on_refund_status", httpStatus: 200 });
    expect(rules(seen.findings)).toContain("app.acknowledgement");
    expect(seen.findings.find((f) => f.rule === "app.acknowledgement")?.requirementIds).toEqual(expect.arrayContaining(["FD-REF-01", "FD-REF-02", "FD-REF-03"]));
  });
});

describe("scenario 101: cancelled after funding, while VKYC is outstanding (either role under test)", () => {
  it("REFUND_PENDING with the refund on the issuer, T+2 business days, to the source account, visible on payment_read", async () => {
    const pair = await vkycPending();
    const cancel = await pair.request("application_cancel");
    expect(both(cancel)).toEqual([]);
    const application = cancel.answer?.body.message.application;
    expect(application).toMatchObject({ state: "REFUND_PENDING", obligedParty: "N-02 DEPOSIT_ISSUER" });
    expect(application.actionRequired).toBeUndefined();
    expect(application.stageStatus).toContainEqual(expect.objectContaining({ stage: "VKYC", status: "SKIPPED" }));
    expect(Date.parse(application.slaDeadline)).toBeLessThan(businessDayDeadline(pair.clock.now(), 2));

    const pushed = await pair.webhook("on_refund_status");
    expect(pushed.findings).toEqual([]);
    expect(pushed.draft.body.message.refund).toMatchObject({ trigger: "INVESTOR_CANCELLATION", state: "INITIATED", paymentInstructionId: expect.any(String) });
    const read = await pair.request("payment_read");
    expect(both(read)).toEqual([]);
    expect(read.answer?.body.message.refunds).toHaveLength(1);
  });

  it("a cancellation before funding is CANCELLED, with no refund", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_confirm");
    const cancel = await pair.request("application_cancel");
    expect(both(cancel)).toEqual([]);
    expect(cancel.answer?.body.message.application).toMatchObject({ state: "CANCELLED" });
    expect(pair.issuer.state.engine.refunds ?? {}).toEqual({});
  });

  it("judging the issuer: cancelled with the money held and no refund", async () => {
    const pair = await vkycPending();
    const x = await pair.request("application_cancel", { answerScenario: { mutate: ['$.message.application.state="CANCELLED"', "$.message.application.obligedParty=undefined", "$.message.application.slaDeadline=undefined"] } });
    expect(rules(x.participantFindings)).toEqual(["issuer.cancellation"]);
    expect(x.participantFindings[0]?.requirementIds).toEqual(expect.arrayContaining(["FD-JRN-04", "FD-REF-02"]));
  });

  it("judging the issuer: a refund deadline beyond T+2 business days", async () => {
    const pair = await vkycPending();
    const x = await pair.request("application_cancel", { answerScenario: { mutate: ['$.message.application.slaDeadline="2026-12-31T18:00:00.000+05:30"'] } });
    expect(rules(x.participantFindings)).toEqual(["issuer.cancellation"]);
  });

  it("judging the issuer: a refund to another account, of another amount, under the wrong trigger", async () => {
    const pair = await vkycPending();
    await pair.request("application_cancel");
    const to = await pair.webhook("on_refund_status", {}, { mutate: ['$.message.refund.destinationAccount.vpa="someone@elsepsp"'] });
    expect(rules(to.findings)).toEqual(["issuer.refund"]);
    expect(to.findings[0]?.requirementIds).toEqual(expect.arrayContaining(["FD-REF-01", "FD-REF-02", "FD-REF-03"]));

    const pair2 = await vkycPending();
    await pair2.request("application_cancel");
    const amount = await pair2.webhook("on_refund_status", {}, { mutate: ['$.message.refund.amount.amount="499000.00"', '$.message.refund.trigger="VKYC_WINDOW_LAPSED"'] });
    expect(amount.findings.map((f) => f.detail)).toEqual([expect.stringMatching(/499000.00/), expect.stringMatching(/INVESTOR_CANCELLATION/)]);
  });

  it("judging the issuer: refunds missing from payment_read", async () => {
    const pair = await vkycPending();
    await pair.request("application_cancel");
    await pair.webhook("on_refund_status");
    const x = await pair.request("payment_read", { answerScenario: { mutate: ["$.message.refunds=[]"] } });
    expect(rules(x.participantFindings)).toEqual(["issuer.refund-visible"]);
  });

  it("judging the issuer: VKYC outstanding expressed as a rejection, with the money held", async () => {
    const pair = await funded();
    const x = await pair.webhook("on_application_state_change", { state: "REJECTED", rejectionCode: "FD-IDENTITY-0011", fieldPath: "/message/parties/0/dateOfBirth" });
    expect(rules(x.findings)).toEqual(["issuer.state-change"]);
    expect(x.findings[0]?.requirementIds).toEqual(expect.arrayContaining(["FD-ERR-01", "FD-ERR-04", "FD-STA-01", "FD-STA-02"]));
  });

  it("judging the issuer: a pushed state with no obligation, a REJECTED one with no coded reason, a terminal one moved", async () => {
    const pair = await funded();
    const noDeadline = await pair.webhook("on_application_state_change", { state: "VERIFICATION_PENDING" }, { mutate: ["$.message.application.slaDeadline=undefined"] });
    expect(rules(noDeadline.findings)).toEqual(["issuer.state-obligation"]);

    const early = await Pair.create();
    await early.bookUntil("eligibility_check");
    const bare = await early.webhook("on_application_state_change", { state: "REJECTED", rejectionCode: "FD-IDENTITY-0011" }, { mutate: ["$.message.application.rejection=undefined"] });
    expect(rules(bare.findings)).toEqual(["issuer.state-change"]);
    const moved = await early.webhook("on_application_state_change", { state: "KYC_PENDING" }, { outOfOrder: true });
    expect(rules(moved.findings)).toEqual(["issuer.state-change"]);
  });

  it("judging the issuer: an action required that is reserved, overdue, or raised on a failed application", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("kyc_initiate");
    const reserved = await pair.webhook("on_action_required", { actionRequired: [{ actionType: "PARTY_ACTION_PENDING", description: "Waiting on the second holder.", obligedParty: "A-01 investor", deadline: "2026-09-18T10:00:00.000+05:30" }] });
    expect(rules(reserved.findings)).toEqual(["issuer.action-required"]);
    expect(reserved.findings[0]?.requirementIds).toEqual(expect.arrayContaining(["FD-STA-01", "FD-ERR-05"]));
    const overdue = await pair.webhook("on_action_required", { actionRequired: [{ actionType: "ADDITIONAL_DATA", description: "Occupation.", obligedParty: "A-01 investor", deadline: "2026-09-16T10:00:00.000+05:30" }] });
    expect(rules(overdue.findings)).toEqual(["issuer.action-required"]);
    const failed = await pair.webhook("on_action_required", {}, { mutate: ['$.message.application.state="REJECTED"'] });
    expect(rules(failed.findings)).toContain("issuer.action-required");
  });

  it("judging the app: a cancellation decided against a version it should have moved past", async () => {
    const pair = await vkycPending();
    const held = Object.values(pair.app.state.applications)[0];
    const x = await pair.request("application_cancel", { scenario: { staleVersion: (held?.version as number) - 2 } });
    expect(rules(x.workbenchFindings)).toEqual(["journey.version-guard"]);
    expect(x.answer?.body.message.error).toMatchObject({ code: "FD-PROTOCOL-0011" });
  });
});

describe("scenario 102: consent withdrawn after booking (either role under test)", () => {
  async function booked(): Promise<Pair> {
    const pair = await Pair.create();
    await pair.bookUntil("on_deposit_booked");
    return pair;
  }

  it("on_consent_withdraw: the consent WITHDRAWN, one outcome per category, as disclosed, with the basis for what is kept", async () => {
    const pair = await booked();
    const x = await pair.request("consent_withdraw");
    expect(both(x)).toEqual([]);
    expect(x.request.pathParams).toEqual({ consentId: expect.stringMatching(/^CNS-/) });
    expect(x.request.body.message).toMatchObject({ withdrawnBy: "PTY-1", withdrawnAt: expect.any(String) });
    const m = x.answer?.body.message;
    expect(m.consent).toMatchObject({ consentId: x.request.pathParams.consentId, purpose: "DEPOSIT_BOOKING", state: "WITHDRAWN" });
    expect(m.application).toBeUndefined();
    const byCategory = Object.fromEntries(m.consequences.map((c: Json) => [c.dataCategory, c]));
    expect(Object.keys(byCategory).sort()).toEqual(["ADDRESS", "CONTACT", "FINANCIAL_ACCOUNT", "IDENTITY", "TAX"]);
    expect(byCategory.FINANCIAL_ACCOUNT).toMatchObject({ outcome: "CANNOT_BE_UNWOUND", regulatoryBasis: expect.stringMatching(/booked/) });
    expect(byCategory.IDENTITY).toMatchObject({ outcome: "RETAINED_UNDER_OBLIGATION", regulatoryBasis: expect.stringMatching(/Money-laundering/) });
    expect(byCategory.CONTACT).toMatchObject({ outcome: "PROCESSING_STOPPED" });
    for (const side of [pair.issuer.state, pair.app.state]) expect(side.engine.consents[x.request.pathParams.consentId as string]?.state).toBe("WITHDRAWN");
    // A withdrawal is not a change to the application: its version stays.
    expect(Object.values(pair.issuer.state.applications)[0]?.state).toBe("BOOKED");
  });

  it("processing under a withdrawn consent stops: a request citing it is refused", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const early = await pair.app.engine.draft(pair.app.state, { action: "eligibility_check" }); // cites the ELIGIBILITY_CHECK consent
    expect(both(await pair.request("consent_withdraw", { userInputs: { purpose: "ELIGIBILITY_CHECK" } }))).toEqual([]);
    const seen = await pair.issuer.engine.observe(stored(pair.issuer.state), { body: early.body, action: "eligibility_check", pathParams: early.pathParams });
    expect(rules(seen.findings)).toEqual(["journey.consent"]);
    expect(seen.verdict?.error?.message).toMatch(/is WITHDRAWN/);
    // The app itself no longer holds a GRANTED one to cite.
    await expect(pair.app.engine.draft(pair.app.state, { action: "eligibility_check" })).rejects.toThrow(/no ELIGIBILITY_CHECK consent/);
  });

  it("judging the issuer: an outcome contradicting the disclosure, with no basis, and a category left out", async () => {
    const pair = await booked();
    const x = await pair.request("consent_withdraw", {
      answerScenario: { mutate: ['$.message.consequences[3].outcome="PURGED"', "$.message.consequences[3].regulatoryBasis=undefined", "$.message.consequences[0].regulatoryBasis=undefined", "$.message.consequences[4]=undefined"] },
    });
    expect(rules(x.participantFindings)).toEqual(["issuer.withdrawal-consequences"]);
    expect(x.participantFindings.map((f) => f.detail)).toEqual([expect.stringMatching(/IDENTITY is RETAINED_UNDER_OBLIGATION but cites no regulatoryBasis/), expect.stringMatching(/no outcome for TAX/), expect.stringMatching(/FINANCIAL_ACCOUNT was disclosed at capture as CANNOT_BE_UNWOUND/)]);
    expect(x.participantFindings[0]?.requirementIds).toEqual(expect.arrayContaining(["FD-CON-05", "FD-CON-07"]));
  });

  it("judging the issuer: the consent not WITHDRAWN", async () => {
    const pair = await booked();
    const x = await pair.request("consent_withdraw", { answerScenario: { mutate: ['$.message.consent.state="GRANTED"'] } });
    expect(rules(x.participantFindings)).toEqual(["issuer.withdrawal-consequences"]);
  });

  it("judging the app: a withdrawal by a party that did not grant the consent is refused", async () => {
    const pair = await booked();
    const x = await pair.request("consent_withdraw", { userInputs: { withdrawnBy: "fd.exampledistributor.in" } });
    expect(rules(x.workbenchFindings)).toEqual(["journey.consent"]);
    expect(x.workbenchFindings[0]).toMatchObject({ fieldPath: "/message/withdrawnBy", requirementIds: expect.arrayContaining(["FD-CON-05", "FD-CON-07"]) });
    expect(x.answer?.body.message).toMatchObject({ consent: { state: "GRANTED" }, consequences: [], error: { code: "FD-PWB-0042" } });
    expect(pair.issuer.state.engine.consents[x.request.pathParams.consentId as string]?.state).toBe("GRANTED");
  });
});

describe("kyc_status_read: consent-gated, and a KycStanding that holds together", () => {
  it("answers a consented read with the standing for the scheme named; the judge finds nothing", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const x = await pair.request("kyc_status_read");
    expect(both(x)).toEqual([]);
    expect(x.answer?.body.message.kycStanding).toMatchObject({ issuerSubscriberId: "fd.examplebank.in", kycRecord: "NOT_HELD", vkycRequired: true, vkycSequencing: "AFTER_FUNDING" });
  });

  it("as issuer, refuses a read whose consent is withdrawn or names another purpose", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const read = await pair.app.engine.draft(pair.app.state, { action: "kyc_status_read" });
    const account = Object.values(pair.app.state.engine.consents).find((c) => c.purpose === "ACCOUNT_VERIFICATION")?.consentId as string;
    const wrong = await pair.issuer.engine.observe(pair.issuer.state, { body: { ...read.body, message: { ...read.body.message, consentId: account } }, action: "kyc_status_read", pathParams: read.pathParams });
    expect(rules(wrong.findings)).toEqual(["journey.consent"]);
    expect(wrong.verdict?.error).toMatchObject({ code: "FD-PWB-0042", fieldPath: "/message/consentId" });
    const elsewhere = await pair.issuer.engine.observe(pair.issuer.state, { body: read.body, action: "kyc_status_read", pathParams: { issuerSubscriberId: "fd.otherbank.in" } });
    expect(rules(elsewhere.findings)).toEqual(["context.addressing"]);
  });

  it("judging the issuer: another issuer named, retryAfter on a definite answer, vkycRequired left out", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const x = await pair.request("kyc_status_read", {
      answerScenario: { mutate: ['$.message.kycStanding.issuerSubscriberId="fd.otherbank.in"', '$.message.kycStanding.retryAfter="PT30S"', "$.message.kycStanding.vkycRequired=undefined"] },
    });
    expect(rules(x.participantFindings)).toEqual(["issuer.kyc-standing"]);
    expect(x.participantFindings).toHaveLength(3);
    expect(x.participantFindings[0]?.requirementIds).toEqual(expect.arrayContaining(["FD-KYC-05", "FD-CON-03"]));
  });
});

describe("an expectation deduced from the bodies alone (a judge replaying a recording)", () => {
  it("a second party_submit with a different PAN is expected to be refused with FD-PROTOCOL-0012, with no expectError given", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("party_submit");
    const x = await pair.request("party_submit", { scenario: { mutate: ['$.message.parties[0].identifiers[0].value="ABCPX9999Z"'] } });
    expect(x.answer?.body.message.error).toMatchObject({ code: "FD-PROTOCOL-0012" });
    expect(x.participantFindings).toEqual([]);
    expect(pair.app.state.engine.messages.find((m) => m.direction === "out" && m.messageId === x.request.messageId)?.expectError).toBe("FD-PROTOCOL-0012");
    // The same PAN again is no contradiction.
    const same = await pair.request("party_submit");
    expect(both(same)).toEqual([]);
  });
});
