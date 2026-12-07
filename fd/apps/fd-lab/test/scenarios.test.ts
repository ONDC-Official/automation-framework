/**
 * The certification scenarios the runner can play, against a fresh workbench's own issuer,
 * over HTTPS. Each scenario is its own test and cites the scenario it covers.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { request } from "@ondc-fd/fd-transport";
import { ErrorCodes, loadErrorCatalogue } from "@ondc-fd/fd-errors";
import type { ScenarioResult } from "@ondc-fd/fd-scenarios";
import { runScenarios } from "@ondc-fd/fd-scenarios";
import type { Workbench } from "@ondc-fd/workbench";
import { runTarget, startWorkbench } from "@ondc-fd/workbench";
import { labExtension } from "../src/index.ts";

let pg: Workbench;
let results: ScenarioResult[] = [];
const stateDir = mkdtempSync(join(tmpdir(), "fd-scenarios-test-"));

before(async () => {
  pg = await startWorkbench({ stateDir, port: 0, callbackDelayMs: 30, realisationDelayMs: 100, extensions: [labExtension()] });
  const codes = new ErrorCodes(loadErrorCatalogue(undefined, pg.routes.spec.sha256));
  results = await runScenarios(runTarget({ edge: pg.edge, evidence: pg.evidence, simulator: pg.simulator, codes, registry: pg.registry, clock: pg.clock, identities: pg.identities, participants: () => [], ...(pg.issuer.workedPan ? { knownPan: pg.issuer.workedPan } : {}) }));
});
after(async () => {
  await pg.close();
});

const passes = (n: number) => () => {
  const r = results.find((x) => x.number === n);
  assert.ok(r, `scenario ${n} did not run`);
  const failed = r.steps.filter((s) => !s.ok);
  assert.equal(r.outcome, "pass", failed.map((s) => `${s.name}: ${s.detail}`).join("\n") || r.reason);
};

describe("certification scenarios against the workbench's own issuer", () => {
  it("scenario 1: happy path, KYC before funding, booked", passes(1)); // @covers scenario:1
  it("scenario 2: existing customer, ETB_CONFIRMED, abbreviated journey, booked", passes(2)); // @covers scenario:2
  it("scenario 3: non-cumulative deposit with a quarterly payout schedule", passes(3)); // @covers scenario:3
  it("scenario 6: quote expires mid-journey, re-quote with previousQuoteId", passes(6)); // @covers scenario:6
  it("scenario 7: abandoned at KYC, resumed by token alone", passes(7)); // @covers scenario:7
  it("scenario 15: action outside the declaration is a PARTICIPANT error", passes(15)); // @covers scenario:15
  it("scenario 17: tampered body refused", passes(17)); // @covers scenario:17
  it("scenario 18: expired ttl refused", passes(18)); // @covers scenario:18
  it("scenario 19: eligibility check without consent refused", passes(19)); // @covers scenario:19
  it("scenario 21: minor nominee without an appointee accepted (appointee optional)", passes(21)); // @covers scenario:21
  it("scenario 22: minor nominee with an appointee accepted and acknowledged", passes(22)); // @covers scenario:22
  it("scenario 23: five nominees refused, never truncated", passes(23)); // @covers scenario:23
  it("scenario 24: successive nomination with allocations refused", passes(24)); // @covers scenario:24
  it("scenario 25: NOMINEE_UPDATE with a replacement nomination completed and acknowledged", passes(25)); // @covers scenario:25
  it("scenario 28: withdrawal below the minimum refused with a fieldPath", passes(28)); // @covers scenario:28
  it("scenario 34: confirm against a stale version after the quote expired", passes(34)); // @covers scenario:34
  it("scenario 35: replayed guarded request gets the original response", passes(35)); // @covers scenario:35
  it("scenario 36: digest of a replaced quote refused", passes(36)); // @covers scenario:36
  it("scenario 37: a different PAN refused, the established value stands", passes(37)); // @covers scenario:37
  it("scenario 39: party_submit with a NOMINEE party refused", passes(39)); // @covers scenario:39
  it("scenario 40: nomination authenticated by an unaccepted method refused", passes(40)); // @covers scenario:40
  it("scenario 42: NOMINEE_UPDATE with the opt-out completed and acknowledged", passes(42)); // @covers scenario:42
  it("scenario 45: NOMINEE_UPDATE and DOCUMENT_REQUEST previews not applicable", passes(45)); // @covers scenario:45
  it("scenario 46: every rejection carries its registered code", passes(46)); // @covers scenario:46
  it("scenario 47: dotted action name refused", passes(47)); // @covers scenario:47
  it("scenario 48: pre-release version refused, release accepted", passes(48)); // @covers scenario:48
  it("scenario 49: http:// URIs refused", passes(49)); // @covers scenario:49
  it("scenario 50: missing bpp_id / bpp_uri refused, broadcast discovery accepted", passes(50)); // @covers scenario:50
  it("scenario 51: context.action not the path's action refused", passes(51)); // @covers scenario:51
  it("scenario 52: another investor app's deposit refused", passes(52)); // @covers scenario:52
  it("scenario 53: accepted ASYNC request acknowledged exactly", passes(53)); // @covers scenario:53
  it("scenario 54: rejected SYNC request is HTTP 200 NACK", passes(54)); // @covers scenario:54
  it("scenario 56: issuer-sent grievance_update refused", passes(56)); // @covers scenario:56
  it("scenario 58: sla_escalation reaches the issuer", passes(58)); // @covers scenario:58
  it("scenario 60: body over 8 MiB refused", passes(60)); // @covers scenario:60

  it("ran every playable scenario and skipped the rest with a reason", () => {
    assert.equal(results.length, 60);
    assert.equal(results.filter((r) => r.outcome !== "skipped").length, 35);
    for (const r of results.filter((x) => x.outcome === "skipped")) assert.ok(r.reason, `scenario ${r.number}`);
  });

  it("left the test clock at real time", () => {
    assert.equal(pg.clock.offset, 0);
  });

  it("recorded each deliberate fault in the evidence", () => {
    const labels = new Set(pg.evidence.since(0).flatMap((e) => (e.fault ? [e.fault] : [])));
    for (const l of ["body changed after signing", "ttl expired", "dotted action name", "http:// in bap_uri"]) assert.ok(labels.has(l), l);
  });
});

describe("the scenario and clock control API", () => {
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await request({ method, url: `${pg.origin}${path}`, insecureTls: true, headers: { "content-type": "application/json", "x-fd-control-token": pg.controlToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: JSON.parse(r.body) as Record<string, unknown> };
  };

  it("lists the catalogue with its coverage", async () => {
    const { status, body } = await call("GET", "/control/scenarios");
    assert.equal(status, 200);
    assert.equal((body["scenarios"] as unknown[]).length, 60);
    assert.equal((body["playable"] as number[]).length, 35);
  });

  it("moves the business clock forward and back to real time", async () => {
    const moved = await call("POST", "/control/clock", { advance: "PT46M" });
    assert.equal(moved.body["offsetMs"], 46 * 60_000);
    assert.equal((await call("POST", "/control/clock", { advanceMs: -5 })).status, 400);
    assert.equal((await call("POST", "/control/clock", { reset: true })).body["offsetMs"], 0);
  });

  it("runs chosen scenarios on request, and refuses an unknown issuer", async () => {
    const { status, body } = await call("POST", "/control/scenarios/run", { numbers: [17, 18] });
    assert.equal(status, 200);
    assert.deepEqual((body["results"] as ScenarioResult[]).map((r) => [r.number, r.outcome]), [[17, "pass"], [18, "pass"]]);
    assert.equal((await call("POST", "/control/scenarios/run", { to: "nobody.example.in" })).status, 400);
  });
});

describe("the judge's report, from the workbench", () => {
  const get = (path: string) => request({ method: "GET", url: `${pg.origin}${path}`, insecureTls: true, headers: { "x-fd-control-token": pg.controlToken } });

  it("judges the issuer the scenarios ran against: PASS, with the scenarios and every check", async () => {
    await request({ method: "POST", url: `${pg.origin}/control/scenarios/run`, insecureTls: true, headers: { "content-type": "application/json", "x-fd-control-token": pg.controlToken }, body: JSON.stringify({ numbers: [17, 37, 52] }) });
    const r = await get(`/control/report?participant=${pg.identities.DEPOSIT_ISSUER.subscriberId}`);
    assert.equal(r.status, 200);
    const { verdict } = JSON.parse(r.body) as { verdict: { verdict: string; checks: { id: string; outcome: string }[]; coverage: { required: string[]; exercised: string[] } } };
    // Three scenarios exercise only part of what an issuer takes part in: nothing fails, so INCOMPLETE.
    assert.equal(verdict.verdict, "INCOMPLETE", JSON.stringify(verdict.checks.filter((c) => c.outcome === "fail")));
    assert.ok(verdict.coverage.exercised.length > 0 && verdict.coverage.exercised.length < verdict.coverage.required.length);
    assert.deepEqual(verdict.checks.map((c) => c.id).sort(), ["callbacks", "conformance", "coverage", "faults", "outcomes", "receipts", "scenarios", "sla", "workbench"]);
  });

  it("serves the HTML report, with personal data masked", async () => {
    const r = await get(`/control/report.html?participant=${pg.identities.DEPOSIT_ISSUER.subscriberId}`);
    assert.equal(r.status, 200);
    assert.match(r.body, /FD conformance report/);
    assert.ok(!r.body.includes("ABCPI1234K") && r.body.includes("XXXXXX234K"));
  });

  it("refuses a participant it does not know", async () => {
    assert.equal((await get("/control/report?participant=nobody.example.in")).status, 400);
  });

  it("writes the evidence file with personal data masked", () => {
    const file = readFileSync(join(stateDir, "evidence.jsonl"), "utf8");
    assert.ok(file.includes("XXXXXX234K"), "the party details should be in the evidence, masked");
    for (const secret of ["ABCPI1234K", "kamala.iyer@example.in", "1964-03-11", "Nungambakkam"]) assert.ok(!file.includes(secret), secret);
  });
});
