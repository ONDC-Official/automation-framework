/**
 * The judge on hand-made evidence: each check is shown passing and failing, so a verdict of PASS
 * is known to mean something. And the masking, field by field.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Exchange } from "@ondc-fd/fd-transport";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { judge, maskJson, maskText, measurableSla, reportHtml } from "../src/index.ts";

const routes = loadRouteTable().routes;
const ME = "bank.example.in";
const T0 = Date.parse("2026-11-28T10:00:00.000Z");
let seq = 0;

function ex(over: Partial<Exchange>): Exchange {
  seq++;
  return { seq, at: new Date(T0 + seq * 100).toISOString(), direction: "out", role: "INVESTOR_APP", counterparty: ME, counterpartyVerified: true, action: "quote_request", method: "POST", url: `https://bank.example.in/fd/v0.1/x`, requestBody: "{}", status: 200, responseBody: "{}", durationMs: 120, findings: [], ...over };
}
const ack = (status: "ACK" | "NACK", code?: string) => JSON.stringify({ context: {}, message: { ack: { status } }, ...(code ? { error: { code, class: "PROTOCOL", message: "x" } } : {}) });
const callback = (action: string, inReplyTo: string, atOffsetMs = 0) => ({ ...ex({ direction: "in", role: "INVESTOR_APP", action, requestBody: JSON.stringify({ fdEnvelope: { inReplyTo }, message: {} }), responseBody: ack("ACK") }), ...(atOffsetMs ? { at: new Date(T0 + atOffsetMs).toISOString() } : {}) });
const verdictOf = (exchanges: Exchange[], over: Partial<Parameters<typeof judge>[0]> = {}) => judge({ exchanges, participant: ME, role: "DEPOSIT_ISSUER", routes, now: T0 + 3_600_000, ...over });
const check = (v: ReturnType<typeof judge>, id: string) => v.checks.find((c) => c.id === id)!;

describe("the judge", () => {
  it("says NO EVIDENCE when the participant exchanged nothing, and ignores other participants", () => {
    const v = verdictOf([ex({ counterparty: "someone.else.in" })]);
    assert.equal(v.verdict, "NO EVIDENCE");
    assert.equal(v.counts.exchanges, 0);
  });

  it("calls one clean exchange INCOMPLETE, and fails one whose answer the edge found wrong", () => {
    assert.equal(verdictOf([ex({})]).verdict, "INCOMPLETE", "one action exercised proves nothing about the rest");
    const v = verdictOf([ex({ findings: [{ severity: "error", code: "ANSWER_SCHEMA", message: "the answer breaks the schema", fieldPath: "/message/quote" }] })]);
    assert.equal(v.verdict, "FAIL");
    assert.match(check(v, "conformance").items[0]!.message, /ANSWER_SCHEMA.*\/message\/quote/);
  });

  it("counts a message the participant sent that the workbench refused against the participant", () => {
    const v = verdictOf([ex({ direction: "in", role: "DEPOSIT_ISSUER", action: "on_application_create", responseBody: ack("NACK", "FD-PROTOCOL-9103"), findings: [{ severity: "error", code: "FD-PROTOCOL-9103", message: "signature invalid" }] })]);
    assert.equal(check(v, "conformance").outcome, "fail");
  });

  it("lists a business refusal of the participant's request as an outcome, not a conformance problem", () => {
    const v = verdictOf([ex({ direction: "in", role: "DEPOSIT_ISSUER", action: "servicing_request_preview", responseBody: ack("NACK", "FD-SERVICING-0007"), findings: [{ severity: "error", code: "FD-SERVICING-0007", message: "withdrawal below minimum", fieldPath: "/message/amount" }] })], { role: "INVESTOR_APP" });
    assert.equal(check(v, "conformance").outcome, "pass");
    assert.equal(check(v, "outcomes").items.length, 1);
    assert.equal(v.verdict, "INCOMPLETE", "not FAIL: a business refusal is an outcome");
  });

  it("counts every action an investor app takes part in: requests it sends, callbacks it receives", () => {
    const v = verdictOf([ex({})], { role: "INVESTOR_APP" });
    for (const a of ["quote_request", "application_create", "on_application_create", "on_deposit_booked", "sla_escalation"]) assert.ok(v.coverage.required.includes(a), a);
  });

  it("expects a deliberately faulty message to be refused, and fails a participant that accepts it", () => {
    const refused = verdictOf([ex({ fault: "ttl expired", responseBody: ack("NACK", "FD-PROTOCOL-9105") })]);
    assert.equal(check(refused, "faults").outcome, "pass");
    assert.equal(refused.verdict, "INCOMPLETE", "not FAIL: a refusal the workbench provoked is not a conformance problem");
    const accepted = verdictOf([ex({ fault: "body changed after signing", responseBody: JSON.stringify({ message: { quote: {} } }) })]);
    assert.equal(check(accepted, "faults").outcome, "fail");
    assert.match(check(accepted, "faults").items[0]!.message, /ACCEPTED/);
  });

  it("finds a missing callback, but not one still within its grace period", () => {
    const sent = ex({ action: "application_create", status: 202, responseBody: ack("ACK"), messageId: "m-1" });
    assert.equal(check(verdictOf([sent]), "callbacks").outcome, "fail");
    assert.equal(check(verdictOf([sent], { now: Date.parse(sent.at) + 1_000 }), "callbacks").outcome, "pass");
    assert.equal(check(verdictOf([sent, callback("on_application_create", "m-1")]), "callbacks").outcome, "pass");
    assert.equal(check(verdictOf([sent, callback("on_application_create", "some-other-message")]), "callbacks").outcome, "fail");
  });

  it("fails a callback or webhook the participant did not acknowledge", () => {
    const ok = ex({ role: "DEPOSIT_ISSUER", action: "on_deposit_booked", status: 200, responseBody: ack("ACK") });
    const lost = ex({ role: "DEPOSIT_ISSUER", action: "on_deposit_booked", status: null, responseBody: "", error: "ECONNREFUSED" });
    assert.equal(check(verdictOf([ok]), "receipts").outcome, "pass");
    const v = verdictOf([ok, lost]);
    assert.equal(check(v, "receipts").outcome, "fail");
    assert.match(check(v, "receipts").items[0]!.message, /ECONNREFUSED/);
  });

  it("measures the response times the spec sets: a SYNC answer limit, a P95, a callback deadline", () => {
    assert.equal(check(verdictOf([ex({ action: "quote_request", durationMs: 2500 })]), "sla").outcome, "pass");
    assert.equal(check(verdictOf([ex({ action: "quote_request", durationMs: 3500 })]), "sla").outcome, "fail");
    const reads = (ms: number) => Array.from({ length: 20 }, () => ex({ action: "deposit_read", method: "GET", durationMs: ms }));
    assert.equal(check(verdictOf(reads(1500)), "sla").outcome, "pass");
    assert.equal(check(verdictOf(reads(2600)), "sla").outcome, "fail");
    const sent = ex({ action: "nominee_register", status: 202, responseBody: ack("ACK"), messageId: "n-1" });
    assert.equal(check(verdictOf([sent, callback("on_nominee_register", "n-1", Date.parse(sent.at) - T0 + 31_000)]), "sla").outcome, "fail");
  });

  it("reads only the SLA figures a run can measure", () => {
    assert.deepEqual(measurableSla("P95 ≤ 2s", "deposit_read"), { p95Ms: 2000 });
    assert.deepEqual(measurableSla("Response: 3 seconds. Minimum quote validity: 30 minutes (D-12).", "quote_request"), { answerMs: 3000 });
    assert.deepEqual(measurableSla("on_nominee_register: 30 seconds (proposed)", "nominee_register"), { callbackMs: 30000 });
    assert.equal(measurableSla("24 hours (state PARTY_PENDING, obliged party A-01)", "party_submit"), undefined);
    assert.equal(measurableSla("1 business day", "consent_withdraw"), undefined);
  });

  it("fails on a failed scenario and reports coverage without judging it", () => {
    const v = verdictOf([ex({})], { scenarios: [{ number: 17, text: "Tampered body", coverage: "automated", outcome: "fail", steps: [{ name: "refused", ok: false, detail: "accepted" }] }, { number: 55, text: "gateway", coverage: "out-of-scope", outcome: "skipped" }] });
    assert.equal(check(v, "scenarios").outcome, "fail");
    assert.match(check(v, "scenarios").summary, /0 of 1 passed; 1 not playable/);
    assert.equal(check(v, "coverage").outcome, "not-run");
    assert.ok(v.coverage.required.includes("quote_request") && v.coverage.required.includes("on_application_create"));
    assert.ok(!v.coverage.required.includes("discovery_schemes_query"), "discovery goes from the investor app to the index; an issuer takes no part in it");
    assert.ok(v.coverage.required.includes("sla_escalation"), "an issuer receives sla_escalation");
  });

  it("passes only when every action the declared groups require was exercised", () => {
    const groups = ["GRIEVANCE"];
    const required = verdictOf([ex({})], { actionGroups: groups }).coverage.required;
    assert.deepEqual(required, ["grievance_raise", "grievance_read", "grievance_update", "on_grievance_raise", "on_grievance_status", "on_grievance_update", "on_sla_escalation", "sla_escalation"]);
    const route = (a: string) => routes.find((r) => r.action === a)!;
    // The issuer receives what the investor app sends (outbound from the workbench) and sends the on_* messages (inbound).
    // A webhook the workbench delivers (sla_escalation) must be acknowledged, as every receipt must.
    const evidence = required.map((a) =>
      route(a).sender === "DEPOSIT_ISSUER"
        ? ex({ direction: "in", role: "INVESTOR_APP", action: a, responseBody: ack("ACK") })
        : ex({ action: a, status: 200, responseBody: route(a).kind === "operation" ? "{}" : ack("ACK") }),
    );
    const v = verdictOf(evidence, { actionGroups: groups });
    assert.deepEqual(v.coverage.exercised, required);
    assert.equal(check(v, "coverage").outcome, "pass");
    assert.equal(v.verdict, "PASS");
    const short = verdictOf(evidence.slice(1), { actionGroups: groups });
    assert.equal(short.verdict, "INCOMPLETE");
    assert.deepEqual(check(short, "coverage").items.map((i) => i.action), [required[0]]);
  });

  it("puts FAIL above INCOMPLETE", () => {
    const v = verdictOf([ex({ findings: [{ severity: "error", code: "ANSWER_SCHEMA", message: "x" }] })]);
    assert.equal(v.verdict, "FAIL");
  });

  it("requires every group when the participant declares none", () => {
    const all = verdictOf([ex({})]).coverage;
    assert.deepEqual(all.actionGroups, ["BOOKING", "DISCOVERY", "DOCUMENTS", "GRIEVANCE", "SERVICING"]);
    assert.equal(all.required.length, routes.filter((r) => r.sender === "DEPOSIT_ISSUER" || r.receiver === "DEPOSIT_ISSUER").length);
  });

  it("calls the run unreliable when the workbench itself was at fault", () => {
    const v = verdictOf([ex({ findings: [{ severity: "error", code: "WORKBENCH_DEFECT", message: "the workbench's message is invalid" }] })]);
    assert.equal(check(v, "workbench").outcome, "fail");
    assert.equal(check(v, "conformance").outcome, "pass", "a workbench defect is not the participant's fault");
  });
});

describe("masking personal data", () => {
  const party = {
    partyId: "PTY-1",
    role: "HOLDER",
    name: "Kamala Iyer",
    dateOfBirth: "1964-03-11",
    identifiers: [{ type: "PAN", value: "ABCPI1234K" }],
    contact: { mobile: "+91-9876543210", email: "kamala.iyer@example.in" },
    address: [{ line1: "14 Nungambakkam High Road", city: "Chennai", pincode: "600034" }],
    taxResidency: [{ country: "IN", taxIdentificationNumber: "ABCPI1234K" }],
  };

  it("masks each kind of field as documented", () => {
    const m = maskJson(party);
    assert.equal(m.name, "K***** I***");
    assert.equal(m.dateOfBirth, "[masked]");
    assert.equal(m.identifiers[0]!.value, "XXXXXX234K");
    assert.equal(m.identifiers[0]!.type, "PAN");
    assert.equal(m.contact.mobile, "XXXXXXXXXX3210");
    assert.equal(m.contact.email, "k**********@example.in");
    assert.equal(m.address[0]!.line1, "[masked]");
    assert.equal(m.address[0]!.city, "[masked]", "a city on an address is masked");
    assert.equal(m.address[0]!.pincode, "60XXXX");
    assert.equal(m.taxResidency[0]!.taxIdentificationNumber, "XXXXXX234K");
  });

  it("masks accounts and UPI ids, but not the names of schemes or documents", () => {
    assert.deepEqual(maskJson({ accountHolderName: "Kamala Iyer", accountNumber: "001234567890", vpa: "kamala@examplepsp" }), { accountHolderName: "K***** I***", accountNumber: "XXXXXXXX7890", vpa: "k*****@examplepsp" });
    assert.deepEqual(maskJson({ scheme: { schemeId: "S1", name: "Regular Fixed Deposit" } }), { scheme: { schemeId: "S1", name: "Regular Fixed Deposit" } });
  });

  it("keeps no body that is not JSON — only its size and hash — and never leaks the original", () => {
    const raw = "PAN ABCPI1234K, mobile 9876543210";
    const kept = maskText(raw);
    assert.ok(!kept.includes("ABCPI1234K") && !kept.includes("9876543210"), kept);
    assert.match(kept, /^\[not JSON: 33 bytes, sha256 [0-9a-f]{64}; not kept/);
    const out = maskText(JSON.stringify({ message: { parties: [party] } }));
    for (const secret of ["ABCPI1234K", "9876543210", "kamala.iyer", "1964-03-11", "Kamala Iyer", "Nungambakkam"]) assert.ok(!out.includes(secret), secret);
  });

  it("masks an inline document's data, a place of birth and an estimated income", () => {
    const m = maskJson({
      message: {
        documents: [{ documentId: "D1", type: "PAN", format: "JPEG", source: "INVESTOR", isDataInline: true, data: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD" }],
        fatcaCrsDeclaration: { placeOfBirth: "Chennai", countryOfBirth: "IN" },
        taxDeclaration: { estimatedTotalIncome: { amount: "340000.00", currency: "INR", minorUnits: 2 } },
      },
    });
    assert.equal(m.message.documents[0]!.data, "[masked: inline document, 24 bytes]");
    assert.equal(m.message.documents[0]!.type, "PAN", "the document's type is kept");
    assert.equal(m.message.fatcaCrsDeclaration.placeOfBirth, "[masked]");
    assert.equal(m.message.fatcaCrsDeclaration.countryOfBirth, "IN");
    assert.equal(m.message.taxDeclaration.estimatedTotalIncome as unknown, "[masked]");
  });

  it("leaves a city that is not on an address — the context's location code — alone", () => {
    assert.deepEqual(maskJson({ context: { location: { country: { code: "IND" }, city: { code: "*" } } } }), { context: { location: { country: { code: "IND" }, city: { code: "*" } } } });
  });

  it("the report escapes what it shows and carries only masked bodies", () => {
    const e = ex({ requestBody: JSON.stringify({ message: { parties: [party] }, note: "<script>alert(1)</script>" }) });
    const html = reportHtml({ verdict: verdictOf([e]), exchanges: [e] });
    assert.ok(!html.includes("<script>alert(1)"), "unescaped markup");
    assert.ok(!html.includes("ABCPI1234K") && html.includes("XXXXXX234K"));
  });
});

describe("the investor-app conformance pack in the verdict", () => {
  const pack = (outcome: "pass" | "fail") => [
    { id: "IA-1", name: "receipted", outcome: "pass" as const, steps: [{ name: "ACK", ok: true, detail: "ACK" }] },
    { id: "IA-2", name: "tampered body refused", outcome, steps: [{ name: "NACK", ok: outcome === "pass", detail: outcome === "pass" ? "NACK" : "a tampered body was accepted (ACK)" }] },
  ];
  it("is absent when the pack was not run", () => {
    assert.equal(check(verdictOf([], { role: "INVESTOR_APP" }), "investor-app-pack"), undefined);
  });
  it("passes when every check passed", () => {
    const c = check(verdictOf([], { role: "INVESTOR_APP", investorAppChecks: pack("pass") }), "investor-app-pack");
    assert.equal(c.outcome, "pass");
    assert.equal(c.summary, "2 of 2 passed");
  });
  it("fails the verdict, naming the failed check and why", () => {
    const v = verdictOf([], { role: "INVESTOR_APP", investorAppChecks: pack("fail") });
    const c = check(v, "investor-app-pack");
    assert.equal(c.outcome, "fail");
    assert.match(c.items[0]!.message, /^IA-2 tampered body refused: a tampered body was accepted/);
    assert.equal(v.verdict, "FAIL");
  });
});

describe("deliberate faults and conforming edits, on webhooks the workbench delivers", () => {
  const webhook = (over: Partial<Exchange>) => ex({ direction: "out", role: "DEPOSIT_ISSUER", action: "on_lifecycle_event", status: 200, responseBody: ack("ACK"), ...over });
  const asApp = (exchanges: Exchange[]) => verdictOf(exchanges, { role: "INVESTOR_APP" });
  it("a correct NACK to a broken webhook is not a missing receipt", () => {
    const v = asApp([webhook({ seq: 1 }), webhook({ seq: 2, fault: "context.ttl changed after signing", responseBody: ack("NACK", "FD-PROTOCOL-9103") })]);
    assert.equal(check(v, "receipts").outcome, "pass");
    assert.equal(check(v, "faults").outcome, "pass");
  });
  it("an edited but conforming webhook is not a fault, and it must be receipted", () => {
    const v = asApp([webhook({ seq: 1, edit: "message_id pinned" })]);
    assert.equal(check(v, "faults").outcome, "not-run");
    assert.equal(check(v, "receipts").outcome, "pass");
    assert.equal(check(asApp([webhook({ seq: 1, edit: "message_id pinned", responseBody: ack("NACK", "FD-PROTOCOL-9102") })]), "receipts").outcome, "fail");
  });
});
