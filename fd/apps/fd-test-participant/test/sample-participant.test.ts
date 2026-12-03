/**
 * The pretend participant (npm run participant) and what the website's FD pages use: a tester
 * registers one of its roles through a session, runs a certification run in that session, reads
 * the run's report, and is certified. For the investor app, `drive` sends the app's own requests
 * to the workbench issuer during the run.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { request } from "@ondc-fd/fd-transport";
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { Workbench } from "@ondc-fd/workbench";
import { startWorkbench } from "@ondc-fd/workbench";
import type { Registration, RegistrationCard } from "../src/sample-participant.ts";
import { drive, SAMPLE_IDS, startSampleParticipant } from "../src/sample-participant.ts";

let wb: Workbench;
let np: Workbench;
let registration: Registration;
const npState = mkdtempSync(join(tmpdir(), "fd-participant-np-"));

const call = async (pg: Workbench, method: string, path: string, body?: unknown) => {
  const r = await request({ method, url: `${pg.origin}${path}`, insecureTls: true, timeoutMs: 120_000, headers: { "content-type": "application/json", "x-fd-control-token": pg.controlToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: JSON.parse(r.body || "{}") as JsonObject };
};
const card = (role: RegistrationCard["role"]) => registration.cards.find((c) => c.role === role)!;
const openSession = (sessionId: string, c: RegistrationCard) =>
  call(wb, "POST", "/control/sessions", { sessionId, userId: "tester", role: c.role, subscriber_id: c.subscriber_id, ukId: c.ukId, signing_public_key: c.signing_public_key, subscriber_url: c.subscriber_url, declaration: c.declaration });

before(async () => {
  wb = await startWorkbench({ stateDir: mkdtempSync(join(tmpdir(), "fd-participant-wb-")), port: 0, callbackDelayMs: 30, realisationDelayMs: 100 });
  ({ np, registration } = await startSampleParticipant({ workbench: wb.origin, stateDir: npState, port: 0, callbackDelayMs: 30, realisationDelayMs: 100 }));
});
after(async () => {
  await np?.close();
  await wb?.close();
});

describe("the pretend participant", () => {
  it("offers both roles with their own ids and keys, and writes them to registration.json", () => {
    assert.deepEqual(registration.cards.map((c) => c.subscriber_id).sort(), [SAMPLE_IDS.DEPOSIT_ISSUER, SAMPLE_IDS.INVESTOR_APP].sort());
    assert.ok(registration.cards.every((c) => c.subscriber_url.startsWith(np.origin) && c.signing_public_key.length > 40));
    assert.ok(card("DEPOSIT_ISSUER").knownPan, "the issuer names a PAN it holds");
    assert.deepEqual(JSON.parse(readFileSync(join(npState, "registration.json"), "utf8")), JSON.parse(JSON.stringify(registration)));
  });

  it("refuses to start when the workbench is not running", async () => {
    await assert.rejects(startSampleParticipant({ workbench: "https://127.0.0.1:1", stateDir: mkdtempSync(join(tmpdir(), "fd-np-x-")), port: 0 }), /cannot reach the workbench/);
  });
});

describe("an issuer session: run, report, certificate", () => {
  const SID = "issuer-session-0001";
  let runId = "";

  it("opens the session and names the workbench investor app as the counterpart", async () => {
    assert.equal((await openSession(SID, card("DEPOSIT_ISSUER"))).status, 200);
    const v = (await call(wb, "GET", `/control/sessions/${SID}`)).body;
    assert.equal((v["counterpart"] as JsonObject)["subscriber_id"], wb.identities.INVESTOR_APP.subscriberId);
  });

  it("plays a scenario in a run started from the session, and finishes it", async () => {
    const run = await call(wb, "POST", "/control/runs", { participant: SAMPLE_IDS.DEPOSIT_ISSUER, sessionId: SID });
    runId = String(run.body["runId"]);
    assert.equal((await call(wb, "GET", `/control/runs/${runId}/report`)).status, 409, "no report before the run finishes");
    const played = await call(wb, "POST", `/control/runs/${runId}/play`, { scenarios: [17], knownPan: card("DEPOSIT_ISSUER").knownPan });
    assert.equal(played.status, 200, JSON.stringify(played.body));
    const finished = await call(wb, "POST", `/control/runs/${runId}/finish`);
    assert.equal(finished.body["status"], "FINISHED", JSON.stringify(finished.body));
  });

  it("serves the run's report from its own masked evidence", async () => {
    const r = await call(wb, "GET", `/control/runs/${runId}/report`);
    assert.equal(r.status, 200);
    const html = String(r.body["html"]);
    assert.match(html, /FD conformance report/);
    assert.match(html, new RegExp(runId));
    assert.equal((await call(wb, "GET", "/control/runs/RUN-NOPE/report")).status, 404);
  });
});

describe("an investor-app session: the app drives its requests during the run", () => {
  const SID = "investor-app-session-0001";

  it("opens the session and names the workbench issuer as the counterpart", async () => {
    assert.equal((await openSession(SID, card("INVESTOR_APP"))).status, 200);
    const v = (await call(wb, "GET", `/control/sessions/${SID}`)).body;
    assert.equal((v["counterpart"] as JsonObject)["subscriber_id"], wb.identities.DEPOSIT_ISSUER.subscriberId);
  });

  it("certifies the app: the pack and webhooks from the workbench, the requests from drive", async () => {
    const run = await call(wb, "POST", "/control/runs", { participant: SAMPLE_IDS.INVESTOR_APP, sessionId: SID, play: { pack: true, sweep: true } });
    assert.equal(run.status, 200, JSON.stringify(run.body));
    const driven = await drive(npState);
    const steps = driven["steps"] as { name: string; ok: boolean; detail: string }[];
    assert.ok(steps.length > 10 && steps.every((s) => s.ok), steps.filter((s) => !s.ok).map((s) => `${s.name}: ${s.detail}`).join("\n"));
    const finished = await call(wb, "POST", `/control/runs/${String(run.body["runId"])}/finish`);
    assert.equal((finished.body["verdict"] as JsonObject)["verdict"], "PASS", JSON.stringify(finished.body["verdict"]));
    const cert = await call(wb, "POST", "/cert/issue", { participant: SAMPLE_IDS.INVESTOR_APP, runs: [run.body["runId"]] });
    assert.equal(((cert.body["certificate"] ?? cert.body) as JsonObject)["verdict"], "VALID", JSON.stringify(cert.body));
  });
});

describe("POST /control/sweep", () => {
  it("needs an issuer to send to, and known groups", async () => {
    assert.equal((await call(np, "POST", "/control/sweep", {})).status, 400);
    assert.equal((await call(np, "POST", "/control/sweep", { to: registration.workbenchIssuer, groups: ["NOPE"] })).status, 400);
    assert.match(String((await call(np, "POST", "/control/sweep", { to: "nobody.example.in" })).body["error"]), /no registered participant/);
  });
});
