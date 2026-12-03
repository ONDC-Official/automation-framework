/**
 * The workbench against participants it does not own. A second workbench, with its own keys
 * and subscriber ids and trusting the first one's Registry (as a participant trusts ONDC's),
 * plays the participant's issuer and investor app:
 *   - certification scenarios with `to` naming the participant issuer
 *   - the investor-app conformance pack against the participant investor app
 * and a deliberately permissive investor app, which ACKs everything, shows the pack failing.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:https";
import type { Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { request } from "@ondc-fd/fd-transport";
import type { JsonObject } from "@ondc-fd/fd-transport";
import { generateKeyPair } from "@ondc-fd/fd-signing";
import type { Workbench } from "@ondc-fd/workbench";
import { startWorkbench } from "@ondc-fd/workbench";
// A self-signed certificate for the lax test app, made the way the workbench makes its own.
import { ensureDir, ensureTls } from "../../fd-workbench/src/state/state-dir.ts";
import { labExtension } from "../src/index.ts";

let wb: Workbench;
let np: Workbench;
let lax: Server;
let laxUri = "";

const call = async (method: string, path: string, body?: unknown) => {
  const r = await request({ method, url: `${wb.origin}${path}`, insecureTls: true, headers: { "content-type": "application/json", "x-fd-control-token": wb.controlToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: JSON.parse(r.body || "{}") as JsonObject };
};
const register = (role: "INVESTOR_APP" | "DEPOSIT_ISSUER", subscriberId: string, ukId: string, publicKey: string, url: string) =>
  call("POST", "/control/participants", { role, subscriber_id: subscriberId, ukId, signing_public_key: publicKey, subscriber_url: url });

before(async () => {
  wb = await startWorkbench({ stateDir: mkdtempSync(join(tmpdir(), "fd-wb-")), port: 0, callbackDelayMs: 30, realisationDelayMs: 100, extensions: [labExtension()] });
  np = await startWorkbench({
    stateDir: mkdtempSync(join(tmpdir(), "fd-np-")),
    port: 0,
    callbackDelayMs: 30,
    realisationDelayMs: 100,
    subscriberIds: { DEPOSIT_ISSUER: "issuer.np-test.local", INDEX: "index.np-test.local", INVESTOR_APP: "investor-app.np-test.local" },
    upstreamRegistry: `${wb.origin}/registry/v2.0/lookup`,
  });
  for (const role of ["DEPOSIT_ISSUER", "INVESTOR_APP"] as const) {
    const id = np.identities[role];
    const r = await register(role, id.subscriberId, id.uniqueKeyId, id.publicKey, id.uri);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  // An investor app that receipts everything, checked or not.
  const tls = ensureTls(ensureDir(mkdtempSync(join(tmpdir(), "fd-lax-"))));
  lax = createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    // Lax only in what it accepts: its receipt is well formed (the received context echoed).
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      let context: unknown = {};
      try {
        context = (JSON.parse(Buffer.concat(chunks).toString("utf8")) as JsonObject)["context"] ?? {};
      } catch {
        /* echo nothing */
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ context, message: { ack: { status: "ACK" } } }));
    });
  });
  await new Promise<void>((r) => lax.listen(0, "127.0.0.1", r));
  laxUri = `https://localhost:${(lax.address() as AddressInfo).port}/fd/v0.1/investor-app`;
  const r = await register("INVESTOR_APP", "lax-app.np-test.local", "l1", generateKeyPair().publicKey, laxUri);
  assert.equal(r.status, 200, JSON.stringify(r.body));
});
after(async () => {
  await wb.close();
  await np.close();
  await new Promise((r) => lax.close(r));
});

type Pack = { investorApp: { subscriberId: string }; results: { id: string; outcome: string; steps: { name: string; ok: boolean; detail: string }[] }[] };
const failures = (p: Pack) => p.results.filter((c) => c.outcome !== "pass").map((c) => `${c.id}: ${c.steps.find((s) => !s.ok)?.detail}`);

describe("certification scenarios against a participant issuer (`to`)", () => {
  it("plays them against the participant, not the workbench's own issuer", async () => {
    const r = await call("POST", "/control/scenarios/run", { to: np.identities.DEPOSIT_ISSUER.subscriberId, numbers: [1, 3, 17, 18, 19, 35, 36, 37, 52, 53] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((r.body["issuer"] as JsonObject)["subscriberId"], "issuer.np-test.local");
    const results = r.body["results"] as { number: number; outcome: string; steps: { ok: boolean; name: string; detail: string }[] }[];
    for (const s of results) assert.equal(s.outcome, "pass", `#${s.number}: ${s.steps.filter((x) => !x.ok).map((x) => `${x.name}: ${x.detail}`).join("; ")}`);
    // The participant's issuer answered: its exchanges are in its own evidence, not the workbench issuer's.
    assert.ok(np.evidence.since(0).some((e) => e.direction === "in" && e.action === "quote_request"));
    assert.ok(!wb.evidence.since(0).some((e) => e.direction === "in" && e.action === "quote_request"), "the workbench's own issuer must not have been asked");
  });

  it("skips clock scenarios and scenario 2 against a participant, saying why", async () => {
    const r = await call("POST", "/control/scenarios/run", { to: np.identities.DEPOSIT_ISSUER.subscriberId, numbers: [2, 6] });
    const results = r.body["results"] as { number: number; outcome: string; reason?: string }[];
    assert.deepEqual(results.map((x) => [x.number, x.outcome]), [[2, "skipped"], [6, "skipped"]]);
    assert.match(String(results[0]!.reason), /knownPan/);
  });

  it("plays scenario 2 when the run names a PAN the participant holds", async () => {
    const r = await call("POST", "/control/scenarios/run", { to: np.identities.DEPOSIT_ISSUER.subscriberId, numbers: [2], knownPan: np.issuer.workedPan });
    const results = r.body["results"] as { number: number; outcome: string; steps: { ok: boolean; detail: string }[] }[];
    assert.equal(results[0]!.outcome, "pass", JSON.stringify(results[0]!.steps));
  });

  it("refuses a `to` that is not a registered issuer", async () => {
    assert.equal((await call("POST", "/control/scenarios/run", { to: "nobody.np-test.local" })).status, 400);
    assert.equal((await call("POST", "/control/scenarios/run", { to: np.identities.INVESTOR_APP.subscriberId })).status, 400);
  });
});

describe("the investor-app conformance pack", () => {
  it("passes against the workbench's own investor app", async () => {
    const r = await call("POST", "/control/investor-app/run", {});
    assert.equal(r.status, 200);
    const pack = r.body as unknown as Pack;
    assert.equal(pack.results.length, 7);
    assert.deepEqual(failures(pack), []);
  });

  it("passes against a participant's conforming investor app", async () => {
    const r = await call("POST", "/control/investor-app/run", { to: np.identities.INVESTOR_APP.subscriberId });
    const pack = r.body as unknown as Pack;
    assert.equal(pack.investorApp.subscriberId, "investor-app.np-test.local");
    assert.deepEqual(failures(pack), []);
    // The refusals the participant gave are reported with their codes.
    const tampered = pack.results.find((c) => c.id === "IA-2")!;
    assert.match(tampered.steps[0]!.detail, /FD-PROTOCOL-9103/);
  });

  it("fails an investor app that receipts everything, check by check", async () => {
    const r = await call("POST", "/control/investor-app/run", { to: "lax-app.np-test.local" });
    const pack = r.body as unknown as Pack;
    const outcome = Object.fromEntries(pack.results.map((c) => [c.id, c.outcome]));
    assert.deepEqual(outcome, { "IA-1": "pass", "IA-2": "fail", "IA-3": "fail", "IA-4": "fail", "IA-5": "fail", "IA-6": "fail", "IA-7": "fail" });
    for (const id of ["IA-2", "IA-3", "IA-4", "IA-5", "IA-6"]) assert.match(pack.results.find((c) => c.id === id)!.steps.at(-1)!.detail, /was accepted \(ACK\)/);
    const report = await call("GET", "/control/report?participant=lax-app.np-test.local");
    const checks = ((report.body["verdict"] as JsonObject)["checks"] as JsonObject[]).find((c) => c["id"] === "investor-app-pack")!;
    assert.equal(checks["outcome"], "fail");
    assert.equal((report.body["verdict"] as JsonObject)["verdict"], "FAIL");
  });

  it("refuses a `to` that is not a registered investor app", async () => {
    assert.equal((await call("POST", "/control/investor-app/run", { to: np.identities.DEPOSIT_ISSUER.subscriberId })).status, 400);
  });
});
