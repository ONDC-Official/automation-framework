/**
 * fd-certification on its own: the plan's rules, the decision and each way it refuses, waivers,
 * the Network Admin signature, lapse, go-live, appeals and the stores.
 */
import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { Verdict } from "@ondc-fd/fd-judge";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { loadCatalogue, SCENARIO_NEEDS } from "@ondc-fd/fd-scenarios";
import { FdValidator, loadSchemaBundle } from "@ondc-fd/fd-schemas";
import { buildPlan, Certification, CertificationError, decide, goLive, loadNetworkAdminKey, signatureValid, statusOf } from "../src/index.ts";
import type { Declaration, Run } from "../src/index.ts";

const table = loadRouteTable();
const validator = new FdValidator(loadSchemaBundle());
const catalogue = loadCatalogue();
const current = { specVersion: table.spec.version, specSha256: table.spec.sha256, tableHash: table.tableHash };
const NOW = new Date("2026-11-28T10:00:00.000Z");

const issuerDecl = (over: Partial<Declaration> = {}): Declaration => ({
  subscriberId: "bank.example.in",
  role: "DEPOSIT_ISSUER",
  legalName: "Example Bank Ltd",
  regulatoryLicence: { regulator: "RBI", licenceType: "SCB" },
  actionGroups: ["BOOKING", "SERVICING"],
  capabilities: { etbCheckSupported: true, servicingActionsSupported: ["PREMATURE_FULL_WITHDRAWAL", "PARTIAL_WITHDRAWAL"] },
  declarationVersion: "3",
  declarationEffectiveFrom: "2026-11-01T00:00:00.000+05:30",
  ...over,
});
const appDecl = (over: Partial<Declaration> = {}): Declaration => ({
  subscriberId: "app.example.in",
  role: "INVESTOR_APP",
  legalName: "Example Investments Pvt Ltd",
  distributionBasis: "AMFI-registered distributor",
  actionGroups: ["BOOKING"],
  declarationVersion: "1",
  declarationEffectiveFrom: "2026-11-01T00:00:00.000+05:30",
  ...over,
});
const req = (p: ReturnType<typeof buildPlan>, r = "required") => p.items.filter((i) => i.requirement === r).map((i) => i.id);

describe("the plan", () => {
  it("requires an issuer's requests and callbacks, and the webhooks after payment; event-driven webhooks are when-seen", () => {
    const p = buildPlan(issuerDecl(), "DEPOSIT_ISSUER", table.routes, catalogue, SCENARIO_NEEDS);
    const required = req(p);
    for (const a of ["quote_request", "on_application_create", "payment_instruct", "on_payment_status", "on_deposit_booked", "servicing_request_preview"]) assert.ok(required.includes(`action:${a}`), a);
    for (const a of ["on_kyc_status", "on_action_required", "on_refund_status", "on_lifecycle_event"]) assert.ok(req(p, "when-seen").includes(`action:${a}`), a);
    assert.ok(req(p, "excluded").includes("action:grievance_raise"), "GRIEVANCE is not declared");
  });

  it("chooses scenarios by groups, servicing types and the ETB check, and excludes the playground-only ones saying why", () => {
    const p = buildPlan(issuerDecl(), "DEPOSIT_ISSUER", table.routes, catalogue, SCENARIO_NEEDS);
    const note = (id: string) => p.items.find((i) => i.id === id)!;
    assert.equal(note("scenario:17").requirement, "required");
    assert.equal(note("scenario:2").requirement, "required", "etbCheckSupported is declared");
    assert.match(note("scenario:6").note, /business clock/);
    assert.match(note("scenario:28").note, /worked deposit/);
    assert.match(note("scenario:58").note, /GRIEVANCE, not declared/);
    const noEtb = buildPlan(issuerDecl({ capabilities: {} }), "DEPOSIT_ISSUER", table.routes, catalogue, SCENARIO_NEEDS);
    assert.match(noEtb.items.find((i) => i.id === "scenario:19")!.note, /etbCheckSupported/);
    const noPartial = buildPlan(issuerDecl({ actionGroups: ["BOOKING", "SERVICING"], capabilities: { servicingActionsSupported: ["PREMATURE_FULL_WITHDRAWAL"] } }), "DEPOSIT_ISSUER", table.routes, catalogue, SCENARIO_NEEDS);
    assert.equal(noPartial.items.find((i) => i.id === "scenario:54")!.requirement, "excluded");
  });

  it("for an investor app: its requests, its webhooks as declared, and the pack on one of them", () => {
    const p = buildPlan(appDecl({ capabilities: { webhooksSupported: ["on_deposit_booked", "on_payment_status"] } }), "INVESTOR_APP", table.routes, catalogue, SCENARIO_NEEDS);
    assert.ok(req(p).includes("action:quote_request"));
    assert.ok(req(p).includes("action:on_deposit_booked"));
    assert.ok(req(p, "excluded").includes("action:on_kyc_status"), "not in webhooksSupported");
    assert.equal(p.packWebhook, "on_deposit_booked");
    assert.equal(p.items.filter((i) => i.kind === "pack").length, 7);
    assert.equal(p.items.filter((i) => i.kind === "scenario").length, 0);
    const all = buildPlan(appDecl(), "INVESTOR_APP", table.routes, catalogue, SCENARIO_NEEDS);
    assert.ok(req(all).includes("action:on_kyc_status"), "declaring nothing binds the app to the spec as written");
  });
});

describe("the declaration", () => {
  const svc = (dir: string) => new Certification({ dir, routes: table, validator, catalogue, needs: SCENARIO_NEEDS, participant: () => undefined, now: () => NOW });
  it("must be the spec's Participant, for this subscriber and role, in effect, with what its role requires", () => {
    const c = svc(mkdtempSync(join(tmpdir(), "fd-cert-")));
    assert.deepEqual(c.declarationProblems(issuerDecl(), "bank.example.in", "DEPOSIT_ISSUER"), []);
    assert.match(c.declarationProblems({ role: "DEPOSIT_ISSUER" }, "bank.example.in", "DEPOSIT_ISSUER")[0]!, /required/);
    assert.match(c.declarationProblems(issuerDecl(), "other.example.in", "DEPOSIT_ISSUER").join(), /subscriberId/);
    assert.match(c.declarationProblems(issuerDecl(), "bank.example.in", "INVESTOR_APP").join(), /role/);
    const { regulatoryLicence: _l, ...noLicence } = issuerDecl();
    assert.match(c.declarationProblems(noLicence, "bank.example.in", "DEPOSIT_ISSUER").join(), /regulatoryLicence/);
    assert.match(c.declarationProblems(appDecl({ distributionBasis: undefined } as Partial<Declaration>), "app.example.in", "INVESTOR_APP").join(), /distributionBasis/);
    assert.match(c.declarationProblems(issuerDecl({ declarationEffectiveFrom: "2027-01-01T00:00:00.000+05:30" }), "bank.example.in", "DEPOSIT_ISSUER").join(), /takes effect/);
  });
});

/** A finished run whose verdict exercised `actions`, with `scenarios` passed and no failed check. */
function run(id: string, over: Partial<Run> = {}, actions: string[] = [], failed?: string): Run {
  const verdict = { participant: "bank.example.in", role: "DEPOSIT_ISSUER", verdict: failed ? "FAIL" : "PASS", checks: failed ? [{ id: "conformance", title: "Messages and answers follow the spec", outcome: "fail", summary: "1 problem", items: [{ message: failed }] }] : [], coverage: { required: [], exercised: actions, actionGroups: [] } } as unknown as Verdict;
  return { runId: id, participant: "bank.example.in", role: "DEPOSIT_ISSUER", status: "FINISHED", startedAt: NOW.toISOString(), fromSeq: 0, toSeq: 10, specSha256: current.specSha256, tableHash: current.tableHash, declarationVersion: "3", verdict, exchanges: 10, evidenceSha256: "e".repeat(64), ...over };
}

describe("the decision", () => {
  const key = loadNetworkAdminKey(mkdtempSync(join(tmpdir(), "fd-na-")));
  const decl = issuerDecl({ actionGroups: ["SERVICING"], capabilities: { servicingActionsSupported: [] } });
  const plan = buildPlan(decl, "DEPOSIT_ISSUER", table.routes, catalogue, SCENARIO_NEEDS);
  const everything = req(plan).filter((i) => i.startsWith("action:")).map((i) => i.slice(7));
  const scenarios = req(plan).filter((i) => i.startsWith("scenario:")).map((i) => ({ number: Number(i.slice(9)), text: "", coverage: "automated", outcome: "pass" as const, steps: [] }));
  const full = run("RUN-A", { scenarios }, everything);
  const make = (runs: Run[], runIds = runs.map((r) => r.runId), waivers: { item: string; reason: string; grantedBy: string }[] = []) => decide({ plan, declaration: decl, runs, runIds, waivers, current, key, now: NOW });

  it("is VALID, and signed, when every required item is met and nothing failed", () => {
    const c = make([full]);
    assert.deepEqual(c.reasons, []);
    assert.equal(c.verdict, "VALID");
    assert.ok(signatureValid(c, key.publicKey));
  });

  it("refuses an unmet item, naming it; a waiver with a reason and grantor meets it", () => {
    const partial = run("RUN-B", { scenarios }, everything.filter((a) => a !== "deposit_read"));
    const refused = make([partial]);
    assert.equal(refused.verdict, "REFUSED");
    assert.match(refused.reasons.join(), /action:deposit_read/);
    const waived = make([partial], ["RUN-B"], [{ item: "action:deposit_read", reason: "read-only API under maintenance", grantedBy: "network-admin@ondc" }]);
    assert.equal(waived.verdict, "VALID");
    assert.equal(waived.items.find((i) => i.id === "action:deposit_read")!.outcome, "waived");
  });

  it("refuses a waiver for something not required, or without a reason", () => {
    assert.throws(() => make([full], ["RUN-A"], [{ item: "action:on_lifecycle_event", reason: "x", grantedBy: "y" }]), /when-seen, not required/);
    assert.throws(() => make([full], ["RUN-A"], [{ item: "action:nothing", reason: "x", grantedBy: "y" }]), /no such item/);
    assert.throws(() => make([full], ["RUN-A"], [{ item: "action:deposit_read", reason: " ", grantedBy: "y" }]), /reason/);
  });

  it("refuses a failed check (not waivable), a run still running, another's, another spec's or another declaration's", () => {
    assert.match(make([run("RUN-F", { scenarios }, everything, "bad digest")]).reasons.join(), /1 failed check/);
    assert.match(make([run("RUN-R", { scenarios, status: "RUNNING" }, everything)]).reasons.join(), /RUNNING, not FINISHED/);
    assert.match(make([run("RUN-O", { scenarios, participant: "other.example.in" }, everything)]).reasons.join(), /other\.example\.in's/);
    assert.match(make([run("RUN-S", { scenarios, specSha256: "0".repeat(64) }, everything)]).reasons.join(), /another spec/);
    assert.match(make([run("RUN-D", { scenarios, declarationVersion: "2" }, everything)]).reasons.join(), /declaration 2/);
    assert.match(make([], []).reasons.join(), /no run/);
  });

  it("counts coverage across runs", () => {
    const half = Math.floor(everything.length / 2);
    const c = make([run("RUN-1", { scenarios }, everything.slice(0, half)), run("RUN-2", {}, everything.slice(half))]);
    assert.equal(c.verdict, "VALID", c.reasons.join());
  });

  it("a changed certificate no longer verifies; another key's signature neither", () => {
    const c = make([full]);
    assert.equal(signatureValid({ ...c, verdict: "REFUSED" }, key.publicKey), false);
    assert.equal(signatureValid({ ...c, items: c.items.slice(1) }, key.publicKey), false);
    const other = loadNetworkAdminKey(mkdtempSync(join(tmpdir(), "fd-na-")));
    assert.equal(signatureValid(c, other.publicKey), false);
  });

  it("a VALID certificate lapses on a spec, route table or declaration change", () => {
    const c = make([full]);
    assert.equal(statusOf(c, current, decl).status, "VALID");
    assert.equal(statusOf(c, { ...current, specSha256: "f".repeat(64) }, decl).status, "LAPSED");
    assert.equal(statusOf(c, { ...current, tableHash: "f".repeat(64) }, decl).status, "LAPSED");
    assert.equal(statusOf(c, current, { ...decl, declarationVersion: "4" }).status, "LAPSED");
    assert.equal(statusOf(c, current, undefined).status, "LAPSED");
  });

  it("lapses when the declaration changes without a new version, or its declarationEffectiveTo passes", () => {
    const c = make([full]);
    const same = statusOf(c, current, { ...decl, legalName: "Another Bank Ltd" });
    assert.deepEqual([same.status, same.reason], ["LAPSED", "declaration 3 has changed without a new version"]);
    const bounded = { ...decl, declarationEffectiveTo: "2026-12-31T23:59:59.000+05:30" };
    const cb = decide({ plan, declaration: bounded, runs: [full], runIds: ["RUN-A"], waivers: [], current, key, now: NOW });
    assert.equal(statusOf(cb, current, bounded, NOW).status, "VALID");
    assert.equal(statusOf(cb, current, bounded, new Date("2027-01-01T00:00:00.000Z")).status, "LAPSED");
  });

  it("cites each run with its window and evidence digest, and refuses a finished run without one", () => {
    const c = make([full]);
    assert.deepEqual(c.runs, [{ runId: "RUN-A", fromSeq: 0, toSeq: 10, exchanges: 10, evidenceSha256: "e".repeat(64) }]);
    const { evidenceSha256: _d, ...noDigest } = full;
    assert.match(make([noDigest as Run]).reasons.join(), /no evidence digest/);
  });

  it("go-live follows the latest certificate, and only a verifying VALID one allows it", () => {
    const valid = make([full]);
    const refused = decide({ plan, declaration: decl, runs: [], runIds: [], waivers: [], current, key, now: new Date(NOW.getTime() + 1000) });
    assert.equal(goLive("bank.example.in", [], key.publicKey, current, decl).allowed, false);
    assert.equal(goLive("bank.example.in", [{ certificate: valid, appeals: [] }], key.publicKey, current, decl).allowed, true);
    const later = goLive("bank.example.in", [{ certificate: valid, appeals: [] }, { certificate: refused, appeals: [] }], key.publicKey, current, decl);
    assert.deepEqual([later.allowed, later.status], [false, "REFUSED"]);
    const forged = goLive("bank.example.in", [{ certificate: { ...valid, findings: [], reasons: [], runs: [] }, appeals: [] }], key.publicKey, current, decl);
    assert.match(forged.reason, /signature/);
  });
});

describe("the service and its stores", () => {
  it("keeps the Network Admin key 0600, runs and certificates across a restart, and appeals", () => {
    const dir = mkdtempSync(join(tmpdir(), "fd-cert-svc-"));
    const decl = issuerDecl();
    const make = () => new Certification({ dir, routes: table, validator, catalogue, needs: SCENARIO_NEEDS, participant: (id) => (id === "bank.example.in" ? { role: "DEPOSIT_ISSUER", declaration: decl } : undefined), now: () => NOW });
    const a = make();
    assert.equal(statSync(join(dir, "key", "network-admin-key.json")).mode & 0o777, 0o600);
    const r = a.startRun("bank.example.in", 0);
    assert.throws(() => a.startRun("bank.example.in", 0), /already has a run/);
    a.stopRun(r.runId);
    const issued = a.issue("bank.example.in", [r.runId]);
    assert.equal(issued.certificate.verdict, "REFUSED");
    const b = make();
    assert.equal(b.key.publicKey, a.key.publicKey, "the key survives a restart");
    assert.equal(b.runs.get(r.runId)!.status, "STOPPED");
    const v = b.verify(issued.certificate.certificateId);
    assert.deepEqual([v.signatureValid, v.status], [true, "REFUSED"]);
    const ap = b.appeal(issued.certificate.certificateId, { reason: "the run was stopped by mistake", by: "bank.example.in" });
    assert.equal(b.resolveAppeal(issued.certificate.certificateId, ap.appealId, { decision: "DISMISSED", by: "network-admin", note: "start a new run" }).status, "DISMISSED");
    assert.throws(() => b.resolveAppeal(issued.certificate.certificateId, ap.appealId, { decision: "UPHELD", by: "x", note: "y" }), /already DISMISSED/);
    assert.throws(() => b.plan("nobody.example.in"), CertificationError);
  });
});
