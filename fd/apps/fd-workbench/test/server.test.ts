import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { request } from "@ondc-fd/fd-transport";
import { generateKeyPair } from "@ondc-fd/fd-signing";
import type { Workbench } from "../src/server.ts";
import { startWorkbench } from "../src/server.ts";

const stateDir = mkdtempSync(join(tmpdir(), "fd-workbench-test-"));
let pg: Workbench;

before(async () => {
  pg = await startWorkbench({ stateDir, port: 0, callbackDelayMs: 50 });
});
after(async () => {
  await pg.close();
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await request({ method, url: `${pg.origin}${path}`, insecureTls: true, headers: { "content-type": "application/json", "x-fd-control-token": pg.controlToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: JSON.parse(res.body) as Record<string, unknown> };
};

describe("the control API", () => {
  it("describes the workbench: three roles, each with a key and a subscriber_url", async () => {
    const { status, body } = await call("GET", "/control/info");
    assert.equal(status, 200);
    const wb = body["workbench"] as { role: string; subscriber_url: string }[];
    assert.deepEqual(wb.map((w) => w.role).sort(), ["DEPOSIT_ISSUER", "INDEX", "INVESTOR_APP"]);
    for (const w of wb) assert.match(w.subscriber_url, /^https:\/\/localhost:\d+\/fd\/v0\.1\/(issuer|index|investor-app)$/);
  });

  it("serves the Registry lookup the ONDC way", async () => {
    const res = await request({ method: "POST", url: `${pg.origin}/registry/v2.0/lookup`, insecureTls: true, body: JSON.stringify({ subscriber_id: "issuer.fd-workbench.local", ukId: "wb-issuer-1" }), headers: { "content-type": "application/json", "x-fd-control-token": pg.controlToken } });
    const list = JSON.parse(res.body) as { signing_public_key: string }[];
    assert.equal(list.length, 1);
    assert.equal(list[0]!.signing_public_key, pg.identities.DEPOSIT_ISSUER.publicKey);
  });

  it("refuses a participant with a malformed key or a missing field", async () => {
    const bad = await call("POST", "/control/participants", { role: "INVESTOR_APP", subscriber_id: "x.in", ukId: "k", signing_public_key: "not-a-key", subscriber_url: "https://x.in/fd/v0.1" });
    assert.equal(bad.status, 400);
    const missing = await call("POST", "/control/participants", { role: "INVESTOR_APP", subscriber_id: "x.in" });
    assert.equal(missing.status, 400);
  });

  it("registers a participant, and warns about an http subscriber_url", async () => {
    const r = await call("POST", "/control/participants", { role: "INVESTOR_APP", subscriber_id: "plain.example.in", ukId: "k1", signing_public_key: generateKeyPair().publicKey, subscriber_url: "http://localhost:9999/fd/v0.1" });
    assert.equal(r.status, 200);
    assert.match(String(r.body["warning"]), /HTTPS/);
  });

});

describe("the control API is guarded", () => {
  const bare = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
    request({ method, url: `${pg.origin}${path}`, insecureTls: true, headers: { "content-type": "application/json", ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

  it("refuses every control call without the token, or with a wrong one", async () => {
    for (const [method, path] of [["GET", "/control/participants"], ["POST", "/control/participants"], ["DELETE", "/control/participants/x"], ["POST", "/control/workbench/mock/flows/new"], ["POST", "/control/send"]] as const) {
      assert.equal((await bare(method, path, {}, method === "POST" ? {} : undefined)).status, 401, `${method} ${path} without a token`);
      assert.equal((await bare(method, path, { "x-fd-control-token": "0".repeat(64) }, method === "POST" ? {} : undefined)).status, 401, `${method} ${path} with a wrong token`);
    }
  });

  it("leaves the public description and the Registry lookup open", async () => {
    assert.equal((await bare("GET", "/control/info")).status, 200);
    assert.equal((await bare("POST", "/registry/v2.0/lookup", {}, { subscriber_id: "issuer.fd-workbench.local" })).status, 200);
  });

  it("accepts the token as ?token= (for an EventSource or a link)", async () => {
    assert.equal((await bare("GET", `/control/participants?token=${pg.controlToken}`)).status, 200);
  });
});

describe("the developer tools are not part of the workbench", () => {
  // apps/fd-lab plugs them in (npm run lab); the workbench alone serves only the website path, the Registry and the control API it uses.
  it("serves no console page", async () => {
    const page = await request({ method: "GET", url: `${pg.origin}/`, insecureTls: true });
    assert.equal(page.status, 404);
    assert.ok(!page.body.includes(pg.controlToken));
  });
  it("has no developer endpoint, even with the control token", async () => {
    for (const [method, path] of [["GET", "/control/actions"], ["GET", "/control/compose/quote_request"], ["POST", "/control/send"], ["GET", "/control/exchanges"], ["GET", "/control/events"], ["GET", "/control/scenarios"], ["POST", "/control/scenarios/run"], ["POST", "/control/sweep"], ["POST", "/control/investor-app/run"], ["GET", "/control/report?participant=x"], ["GET", "/control/report.html?participant=x"], ["GET", "/control/clock"], ["POST", "/control/clock"]] as const) {
      assert.equal((await call(method, path, method === "POST" ? {} : undefined)).status, 404, `${method} ${path}`);
    }
  });
});

describe("the workbench's own identities are reserved", () => {
  for (const [role, id] of [["DEPOSIT_ISSUER", "issuer.fd-workbench.local"], ["INVESTOR_APP", "investor-app.fd-workbench.local"], ["DEPOSIT_ISSUER", "index.fd-workbench.local"]] as const) {
    it(`refuses to register ${id}, and its Registry key is unchanged`, async () => {
      const before = await pg.registry.lookup(id);
      const r = await call("POST", "/control/participants", { role, subscriber_id: id, ukId: before!.ukId, signing_public_key: generateKeyPair().publicKey, subscriber_url: "https://evil.example/fd/v0.1" });
      assert.equal(r.status, 400);
      assert.match(String(r.body["error"]), /workbench's own subscriber id/);
      assert.equal((await pg.registry.lookup(id, before!.ukId))?.signing_public_key, before!.signing_public_key);
    });
  }
  it("refuses to delete a workbench identity", async () => {
    const r = await call("DELETE", "/control/participants/issuer.fd-workbench.local");
    assert.equal(r.status, 400);
    assert.ok(await pg.registry.lookup("issuer.fd-workbench.local"));
  });
  it("refuses it from code too, not only over HTTP", () => {
    assert.throws(() => pg.register({ subscriber_id: "issuer.fd-workbench.local", ukId: "x", signing_public_key: generateKeyPair().publicKey, subscriber_url: "https://e/fd/v0.1", role: "DEPOSIT_ISSUER" }), /workbench's own/);
  });
});
