/**
 * The phase 8 gate, over HTTP: a participant is certified from a full run, the certificate is
 * signed by the Network Admin key and verifies, and the go-live check passes. A second
 * workbench plays the participant (its own keys and ids, trusting the first one's Registry):
 *   - its issuer, certified by the workbench as investor app (plan scenarios + the coverage sweep)
 *   - its investor app, certified by the workbench as issuer (the pack + the webhook sweep),
 *     with the app's own requests driven against the workbench's issuer during the run
 * and then what must not pass: an unfinished run, a tampered certificate, a changed declaration.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { request } from "@ondc-fd/fd-transport";
import type { JsonObject } from "@ondc-fd/fd-transport";
import { ErrorCodes, loadErrorCatalogue } from "@ondc-fd/fd-errors";
import { runSweep } from "@ondc-fd/fd-scenarios";
import { verifyBytes } from "@ondc-fd/fd-signing";
import { jcs } from "@ondc-fd/fd-calculations";
import type { Workbench } from "../../src/server.ts";
import { startWorkbench } from "../../src/server.ts";
import { runTarget } from "../../src/workbench-parts.ts";
import type { Participant } from "../../src/state/state-dir.ts";

let wb: Workbench;
let np: Workbench;

type R = { status: number; body: JsonObject };
const http = async (pg: Workbench, method: string, path: string, body?: unknown, token = true): Promise<R> => {
  const r = await request({ method, url: `${pg.origin}${path}`, insecureTls: true, headers: { "content-type": "application/json", ...(token ? { "x-fd-control-token": pg.controlToken } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: JSON.parse(r.body || "{}") as JsonObject };
};
const call = (method: string, path: string, body?: unknown) => http(wb, method, path, body);
const pub = (path: string) => http(wb, "GET", path, undefined, false);

const issuerDecl = () => ({ ...np.issuer.participant(), actionGroups: ["BOOKING", "SERVICING", "GRIEVANCE"], declarationEffectiveFrom: "2026-01-01T00:00:00.000+05:30" });
const appDecl = (version = "1") => ({
  subscriberId: np.identities.INVESTOR_APP.subscriberId,
  role: "INVESTOR_APP",
  legalName: "NP Investments (test)",
  distributionBasis: "AMFI-registered distributor",
  actionGroups: ["BOOKING", "SERVICING", "GRIEVANCE"],
  declarationVersion: version,
  declarationEffectiveFrom: "2026-01-01T00:00:00.000+05:30",
});

before(async () => {
  wb = await startWorkbench({ stateDir: mkdtempSync(join(tmpdir(), "fd-cert-wb-")), port: 0, callbackDelayMs: 30, realisationDelayMs: 100 });
  np = await startWorkbench({
    stateDir: mkdtempSync(join(tmpdir(), "fd-cert-np-")),
    port: 0,
    callbackDelayMs: 30,
    realisationDelayMs: 100,
    subscriberIds: { DEPOSIT_ISSUER: "issuer.np-cert.local", INDEX: "index.np-cert.local", INVESTOR_APP: "investor-app.np-cert.local" },
    upstreamRegistry: `${wb.origin}/registry/v2.0/lookup`,
  });
});
after(async () => {
  await wb.close();
  await np.close();
});

const unmet = (cert: JsonObject) => ((cert["items"] as JsonObject[]) ?? []).filter((i) => i["outcome"] === "unmet").map((i) => `${String(i["id"])}: ${String(i["detail"])}`);

describe("a participant issuer: plan, full run, VALID certificate, go-live", () => {
  const id = () => np.identities.DEPOSIT_ISSUER.subscriberId;
  let certificateId = "";

  it("registers with a capability declaration (the spec's Participant), and refuses a bad one", async () => {
    const i = np.identities.DEPOSIT_ISSUER;
    const base = { role: "DEPOSIT_ISSUER", subscriber_id: i.subscriberId, ukId: i.uniqueKeyId, signing_public_key: i.publicKey, subscriber_url: i.uri };
    const noLicence: JsonObject = { ...issuerDecl() };
    delete noLicence["regulatoryLicence"];
    const bad = await call("POST", "/control/participants", { ...base, declaration: noLicence });
    assert.equal(bad.status, 400);
    assert.match(String(bad.body["error"]), /regulatoryLicence/);
    const ok = await call("POST", "/control/participants", { ...base, declaration: issuerDecl() });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });

  it("has no go-live before any certificate", async () => {
    const g = await pub(`/golive/${id()}`);
    assert.deepEqual([g.body["allowed"], g.body["status"]], [false, "NONE"]);
  });

  it("plans from the declaration", async () => {
    const plan = (await call("GET", `/control/certification/plan?participant=${id()}`)).body;
    const items = plan["items"] as JsonObject[];
    const of = (x: string) => items.find((i) => i["id"] === x)!["requirement"];
    assert.equal(of("action:quote_request"), "required");
    assert.equal(of("action:on_kyc_status"), "when-seen");
    assert.equal(of("action:document_list"), "excluded", "DOCUMENTS is not declared");
    assert.equal(of("scenario:2"), "required", "the workbench issuer declares etbCheckSupported");
    assert.equal(of("scenario:6"), "excluded");
  });

  it("refuses to certify a run that has not finished", async () => {
    const r = await call("POST", "/control/runs", { participant: id() });
    const c = await call("POST", "/cert/issue", { participant: id(), runs: [r.body["runId"]] });
    assert.equal((c.body["certificate"] as JsonObject)["verdict"], "REFUSED");
    assert.match(((c.body["certificate"] as JsonObject)["reasons"] as string[]).join(), /RUNNING, not FINISHED/);
    assert.equal((await call("DELETE", `/control/runs/${String(r.body["runId"])}`)).body["status"], "STOPPED");
  });

  it("refuses to finish a run whose start the bounded evidence log no longer holds", async () => {
    const r = await call("POST", "/control/runs", { participant: id() });
    for (let i = 0; i < 2001; i++) wb.evidence.record({ direction: "in", role: "DEPOSIT_ISSUER", action: null, method: "GET", url: "/", requestBody: "", status: 404, responseBody: "", durationMs: 0, findings: [] });
    const f = await call("POST", `/control/runs/${String(r.body["runId"])}/finish`);
    assert.equal(f.status, 409);
    assert.match(String(f.body["error"]), /no longer holds the start of the run/);
    await call("DELETE", `/control/runs/${String(r.body["runId"])}`);
  });

  it("a full run (plan scenarios + coverage sweep) gives a VALID certificate, signed by the Network Admin", async () => {
    const r = await call("POST", "/control/runs", { participant: id(), play: { scenarios: true, sweep: true }, knownPan: np.issuer.workedPan, finish: true });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
    assert.equal(r.body["status"], "FINISHED");
    for (const s of (r.body["scenarios"] as JsonObject[]) ?? []) assert.equal(s["outcome"], "pass", `scenario ${String(s["number"])}`);
    for (const s of (r.body["sweep"] as JsonObject[]) ?? []) assert.equal(s["ok"], true, `${String(s["name"])}: ${String(s["detail"])}`);
    const issued = await call("POST", "/cert/issue", { participant: id(), runs: [r.body["runId"]] });
    const cert = issued.body["certificate"] as JsonObject;
    assert.deepEqual(cert["reasons"], [], unmet(cert).join("\n"));
    assert.equal(cert["verdict"], "VALID");
    certificateId = String(cert["certificateId"]);
    // The masked evidence of the run was kept.
    const evidence = readFileSync(String(r.body["evidenceFile"]), "utf8").trim().split("\n");
    assert.equal(evidence.length, r.body["exchanges"]);
  });

  it("verifies publicly with the Network Admin key, independently of the service", async () => {
    const v = await pub(`/cert/${certificateId}/verify`);
    assert.deepEqual([v.body["signatureValid"], v.body["status"]], [true, "VALID"]);
    const key = (await pub("/cert/key")).body;
    const { signature, ...rest } = (await pub(`/cert/${certificateId}`)).body["certificate"] as JsonObject;
    assert.ok(verifyBytes(Buffer.from(jcs(rest), "utf8"), String(signature), String(key["publicKey"])));
    assert.equal(verifyBytes(Buffer.from(jcs({ ...rest, verdict: "REFUSED" }), "utf8"), String(signature), String(key["publicKey"])), false);
  });

  it("verification sees evidence changed after the decision", async () => {
    const cert = (await pub(`/cert/${certificateId}`)).body["certificate"] as JsonObject;
    const runId = String(((cert["runs"] as JsonObject[])[0]!)["runId"]);
    const file = String((await call("GET", `/control/runs/${runId}`)).body["evidenceFile"]);
    const original = readFileSync(file, "utf8");
    assert.equal((await pub(`/cert/${certificateId}/verify`)).body["evidenceIntact"], true);
    writeFileSync(file, original.replace(/\n$/, "") + "\n{}\n");
    const v = (await pub(`/cert/${certificateId}/verify`)).body;
    assert.equal(v["evidenceIntact"], false);
    assert.match((v["evidenceProblems"] as string[]).join(), /changed since the decision/);
    writeFileSync(file, original);
    assert.equal((await pub(`/cert/${certificateId}/verify`)).body["evidenceIntact"], true);
  });

  it("passes the go-live check", async () => {
    const g = await pub(`/golive/${id()}`);
    assert.deepEqual([g.body["allowed"], g.body["status"], g.body["certificateId"]], [true, "VALID", certificateId]);
  });

  it("issuing needs the control token; verifying does not", async () => {
    assert.equal((await http(wb, "POST", "/cert/issue", { participant: id(), runs: [] }, false)).status, 401);
    assert.equal((await pub(`/cert/${certificateId}`)).status, 200);
    assert.equal((await pub("/cert/FDC-NOPE")).status, 404);
  });
});

describe("a participant investor app: pack + webhooks + its own requests, VALID, then lapse on a new declaration", () => {
  const id = () => np.identities.INVESTOR_APP.subscriberId;
  let certificateId = "";

  it("a full run gives a VALID certificate", async () => {
    const a = np.identities.INVESTOR_APP;
    const reg = await call("POST", "/control/participants", { role: "INVESTOR_APP", subscriber_id: a.subscriberId, ukId: a.uniqueKeyId, signing_public_key: a.publicKey, subscriber_url: a.uri, declaration: appDecl() });
    assert.equal(reg.status, 200, JSON.stringify(reg.body));
    // The participant's app knows the workbench's issuer, as it would from the Registry.
    const wi = wb.identities.DEPOSIT_ISSUER;
    assert.equal((await http(np, "POST", "/control/participants", { role: "DEPOSIT_ISSUER", subscriber_id: wi.subscriberId, ukId: wi.uniqueKeyId, signing_public_key: wi.publicKey, subscriber_url: wi.uri })).status, 200);

    const r = await call("POST", "/control/runs", { participant: id(), play: { pack: true, sweep: true } });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    for (const c of (r.body["pack"] as JsonObject[]) ?? []) assert.equal(c["outcome"], "pass", JSON.stringify(c));
    for (const s of (r.body["sweep"] as JsonObject[]) ?? []) assert.equal(s["ok"], true, `${String(s["name"])}: ${String(s["detail"])}`);

    // The app's tester drives its requests against the workbench's issuer, inside the run.
    const npParticipants = (await http(np, "GET", "/control/participants")).body as unknown as Participant[];
    const target = runTarget({ edge: np.edge, evidence: np.evidence, simulator: np.simulator, codes: new ErrorCodes(loadErrorCatalogue()), registry: np.registry, clock: np.clock, identities: np.identities, participants: () => npParticipants }, wi.subscriberId);
    const steps = await runSweep(target, { groups: appDecl().actionGroups, etb: true, ...(wb.issuer.workedPan ? { pan: wb.issuer.workedPan } : {}) });
    for (const s of steps) assert.equal(s.ok, true, `${s.name}: ${s.detail}`);

    const f = await call("POST", `/control/runs/${String(r.body["runId"])}/finish`);
    assert.equal(f.body["status"], "FINISHED", JSON.stringify(f.body).slice(0, 300));
    const issued = await call("POST", "/cert/issue", { participant: id(), runs: [r.body["runId"]] });
    const cert = issued.body["certificate"] as JsonObject;
    assert.deepEqual(cert["reasons"], [], `${unmet(cert).join("\n")}\n${JSON.stringify(cert["findings"])}`);
    assert.equal(cert["verdict"], "VALID");
    certificateId = String(cert["certificateId"]);
    assert.equal((await pub(`/golive/${id()}`)).body["allowed"], true);
  });

  it("lapses when the participant registers a new declaration version, and go-live then refuses", async () => {
    const a = np.identities.INVESTOR_APP;
    await call("POST", "/control/participants", { role: "INVESTOR_APP", subscriber_id: a.subscriberId, ukId: a.uniqueKeyId, signing_public_key: a.publicKey, subscriber_url: a.uri, declaration: appDecl("2") });
    const v = await pub(`/cert/${certificateId}/verify`);
    assert.deepEqual([v.body["signatureValid"], v.body["status"]], [true, "LAPSED"]);
    const g = await pub(`/golive/${id()}`);
    assert.deepEqual([g.body["allowed"], g.body["status"]], [false, "LAPSED"]);
  });

  it("records an appeal and its resolution against a decision", async () => {
    const ap = await call("POST", `/cert/${certificateId}/appeals`, { reason: "the new declaration only adds a webhook", by: id() });
    assert.equal(ap.body["status"], "OPEN");
    const res = await call("POST", `/cert/${certificateId}/appeals/${String(ap.body["appealId"])}/resolve`, { decision: "DISMISSED", by: "network-admin", note: "a new declaration needs a new run" });
    assert.equal(res.body["status"], "DISMISSED");
    assert.equal(((await pub(`/cert/${certificateId}`)).body["appeals"] as JsonObject[]).length, 1);
  });
});
