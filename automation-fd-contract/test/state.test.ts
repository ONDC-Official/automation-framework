import { describe, expect, it } from "vitest";
import {
  appendDepositEvent,
  deserialiseState,
  emptyState,
  establishedConflicts,
  establishFields,
  lookupReplay,
  putApplication,
  putDeposit,
  putGrievance,
  putQuote,
  putServicingRequest,
  recordReplay,
  replayKey,
  serialiseState,
  stateProblems,
  StateError,
  updateApplication,
  type ApplicationRecord,
  type FdTransactionState,
  type JsonObject,
  type QuoteRecord,
  type ReplayEntry,
} from "../src/index.js";
import { example } from "./helpers.js";

const AT = "2026-09-17T10:19:10.000+05:30";
const quote = (example("QuoteResponse").message as { quote: JsonObject }).quote;

const quoteRecord: QuoteRecord = {
  quoteId: "QT-EXBANK-77120031",
  origin: "received",
  quote,
  termsDigest: quote.termsDigest as { algorithm: string; value: string },
  validFrom: quote.validFrom as string,
  validTill: quote.validTill as string,
  issuerSubscriberId: "fd.examplebank.in",
  messageId: "9d33f6b1-0c4a-4a77-8d21-11b0c4e7a220",
  recordedAt: AT,
};

const application: ApplicationRecord = {
  applicationId: "APP-EXAPP-2026-0917-004412",
  version: 1,
  state: "QUOTED",
  established: {},
  quoteId: "QT-EXBANK-77120031",
  quoteDigest: quoteRecord.termsDigest.value,
  bapId: "fd.exampledistributor.in",
  bppId: "fd.examplebank.in",
  updatedAt: AT,
};

const replay: ReplayEntry = {
  senderId: "fd.exampledistributor.in",
  recipientId: "fd.examplebank.in",
  action: "application_create",
  messageId: "2f1d4a77-9ac0-4f52-b0c1-6f7b39a8f201",
  response: { context: { action: "application_create" }, message: { ack: { status: "ACK" } } },
  httpStatus: 202,
  receivedAt: AT,
};

function populated(): FdTransactionState {
  let s = emptyState("6a0b6b2e-64c4-4c8a-9b2a-3f6f1c2d55aa");
  s = putQuote(s, quoteRecord);
  s = putApplication(s, application);
  s = establishFields(s, application.applicationId, {
    "/quoteId": "QT-EXBANK-77120031",
    "/depositTerms/principal": { amount: "500000.00", currency: "INR", minorUnits: 2 },
  });
  s = putDeposit(s, { depositId: "FD-EXBANK-0000912233", applicationId: application.applicationId, state: "BOOKED", events: [], updatedAt: AT });
  s = appendDepositEvent(s, "FD-EXBANK-0000912233", { eventId: "EVT-1", eventType: "INTEREST_PAID", eventDate: "2026-12-18", recordedAt: AT });
  s = putServicingRequest(s, { servicingRequestId: "SRQ-1", depositId: "FD-EXBANK-0000912233", requestType: "PARTIAL_WITHDRAWAL", state: "SUBMITTED", previewId: "PRV-1", updatedAt: AT });
  s = putGrievance(s, { grievanceId: "GRV-1", subjectType: "APPLICATION", subjectRef: application.applicationId, state: "RAISED", updatedAt: AT });
  s = recordReplay(s, replay);
  return s;
}

describe("state", () => {
  it("starts empty and valid", () => {
    const s = emptyState();
    expect(s).toEqual({ formatVersion: 1, transactionId: null, quotes: {}, applications: {}, deposits: {}, servicingRequests: {}, grievances: {}, replay: {} });
    expect(stateProblems(s)).toEqual([]);
  });

  it("round-trips through its stored form unchanged", () => {
    const s = populated();
    const text = serialiseState(s);
    expect(typeof text).toBe("string");
    expect(deserialiseState(text)).toEqual(s);
    expect(serialiseState(deserialiseState(text))).toBe(text);
  });

  it("keeps the quote exactly as received", () => {
    const s = deserialiseState(serialiseState(populated()));
    expect(s.quotes["QT-EXBANK-77120031"]?.quote).toEqual(quote);
  });

  it("refuses to read back something that is not a state", () => {
    expect(() => deserialiseState("not json")).toThrow(StateError);
    expect(() => deserialiseState("{}")).toThrow(/formatVersion/);
    const wrongKey = JSON.parse(serialiseState(populated()));
    wrongKey.applications["OTHER"] = wrongKey.applications[application.applicationId];
    expect(() => deserialiseState(JSON.stringify(wrongKey))).toThrow(/applicationId is/);
  });

  it("never mutates its input", () => {
    const before = populated();
    const frozen = serialiseState(before);
    putApplication(before, { ...application, version: 2 });
    updateApplication(before, application.applicationId, (a) => ({ ...a, state: "PARTY_PENDING", version: 2 }));
    establishFields(before, application.applicationId, { "/fundingAccount": { accountNumber: "1" } });
    appendDepositEvent(before, "FD-EXBANK-0000912233", { eventId: "EVT-2", eventType: "MATURITY_DUE", eventDate: "2027-09-01", recordedAt: AT });
    recordReplay(before, { ...replay, messageId: "00000000-0000-4000-8000-000000000000" });
    expect(serialiseState(before)).toBe(frozen);
  });

  it("refuses a different quote under a quoteId already held", () => {
    const s = populated();
    expect(putQuote(s, structuredClone(quoteRecord))).toEqual(s);
    expect(() => putQuote(s, { ...quoteRecord, quote: { ...quote, validTill: "2026-09-17T12:00:00.000+05:30" } })).toThrow(/never reused/);
  });

  it("updates an application by id, and only a held one", () => {
    const s = updateApplication(populated(), application.applicationId, (a) => ({ ...a, version: 2, state: "PARTY_PENDING" }));
    expect(s.applications[application.applicationId]).toMatchObject({ version: 2, state: "PARTY_PENDING" });
    expect(() => updateApplication(s, "APP-NONE", (a) => a)).toThrow(/not held/);
    expect(() => updateApplication(s, application.applicationId, (a) => ({ ...a, applicationId: "X" }))).toThrow(/cannot change/);
  });
});

describe("established fields (FD-IDN-06)", () => {
  const held = () => populated().applications[application.applicationId] as ApplicationRecord;

  it("treats the same value again as no conflict, and a different value as one", () => {
    expect(establishedConflicts(held(), { "/depositTerms/principal": { currency: "INR", amount: "500000.00", minorUnits: 2 } })).toEqual([]);
    expect(establishedConflicts(held(), { "/depositTerms/principal": { amount: "600000.00", currency: "INR", minorUnits: 2 } })).toEqual([
      {
        fieldPath: "/depositTerms/principal",
        established: { amount: "500000.00", currency: "INR", minorUnits: 2 },
        supplied: { amount: "600000.00", currency: "INR", minorUnits: 2 },
      },
    ]);
    expect(establishedConflicts(held(), { "/fundingAccount": { accountNumber: "1" } })).toEqual([]);
  });

  it("never silently overwrites; the defined change path replaces explicitly", () => {
    const s = populated();
    expect(() => establishFields(s, application.applicationId, { "/quoteId": "QT-EXBANK-77120588" })).toThrow(/established/);
    const requoted = establishFields(s, application.applicationId, { "/quoteId": "QT-EXBANK-77120588" }, { replace: true });
    expect(requoted.applications[application.applicationId]?.established["/quoteId"]).toBe("QT-EXBANK-77120588");
  });
});

describe("deposit events", () => {
  it("records a redelivered event once, and refuses a different event under the same id", () => {
    const s = populated();
    const again = appendDepositEvent(s, "FD-EXBANK-0000912233", { eventId: "EVT-1", eventType: "INTEREST_PAID", eventDate: "2026-12-18", recordedAt: "later" });
    expect(again).toBe(s);
    expect(() => appendDepositEvent(s, "FD-EXBANK-0000912233", { eventId: "EVT-1", eventType: "MATURED", eventDate: "2027-09-18", recordedAt: AT })).toThrow(/different content/);
    expect(() => appendDepositEvent(s, "FD-NONE", { eventId: "E", eventType: "MATURED", eventDate: "2027-09-18", recordedAt: AT })).toThrow(/not held/);
  });
});

describe("idempotency replay store", () => {
  it("replays the first response stored for a scope", () => {
    const s = populated();
    expect(lookupReplay(s, replay)).toEqual(replay);
    const second = recordReplay(s, { ...replay, response: { different: true }, httpStatus: 200 });
    expect(second).toBe(s);
    expect(lookupReplay(second, replay)?.response).toEqual(replay.response);
  });

  it("scopes by sender, recipient and action as well as message_id", () => {
    const s = populated();
    expect(lookupReplay(s, { ...replay, action: "on_application_create" })).toBeUndefined();
    expect(lookupReplay(s, { ...replay, senderId: "other.app.in" })).toBeUndefined();
    expect(replayKey(replay)).not.toBe(replayKey({ ...replay, recipientId: "other.bank.in" }));
  });

  it("stores plain JSON only", () => {
    expect(() => recordReplay(emptyState(), { ...replay, response: { at: new Date() } as unknown as JsonObject })).toThrow(/plain JSON/);
  });
});
