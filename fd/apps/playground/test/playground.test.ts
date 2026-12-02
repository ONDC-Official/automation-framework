import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { request } from "@ondc-fd/fd-edge";
import { generateKeyPair } from "@ondc-fd/fd-wire";
import { runDemo } from "../src/lab/demo.ts";
import type { Playground } from "../src/playground.ts";
import { startPlayground } from "../src/playground.ts";

const stateDir = mkdtempSync(join(tmpdir(), "fd-playground-test-"));
let pg: Playground;

before(async () => {
  pg = await startPlayground({ stateDir, port: 0, callbackDelayMs: 50 });
});
after(async () => {
  await pg.close();
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await request({ method, url: `${pg.origin}${path}`, insecureTls: true, headers: { "content-type": "application/json", "x-fd-control-token": pg.controlToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: JSON.parse(res.body) as Record<string, unknown> };
};

describe("the playground, end to end over HTTPS", () => {
  it("passes every demo check", async () => {
    const results = await runDemo(pg, stateDir);
    const failed = results.filter((r) => !r.ok);
    assert.deepEqual(failed, [], failed.map((f) => `${f.name}: ${f.detail}`).join("\n"));
    assert.equal(results.length, 23);
  });

  it("leaves no error in the evidence other than the rejections the demo provoked", () => {
    const provoked = new Set(["FD-PROTOCOL-9102", "FD-PROTOCOL-9103", "FD-PROTOCOL-9104", "FD-PROTOCOL-9105", "FD-PROTOCOL-9109", "FD-PARTICIPANT-9101", "FD-SERVICING-0007"]);
    const unexpected = pg.evidence.since(0).flatMap((e) => e.findings.filter((f) => f.severity === "error" && !provoked.has(f.code)).map((f) => `#${e.seq} ${e.action} ${f.code} ${f.message}`));
    assert.deepEqual(unexpected, []);
  });
});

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

  it("composes a body for every action the workbench can send", async () => {
    const actions = (await call("GET", "/control/actions")).body as unknown as { action: string; method: string; kind: string; sender: string }[];
    for (const a of actions.filter((x) => x.method === "POST" && x.kind !== "callback" && x.sender !== "INDEX")) {
      const { status } = await call("GET", `/control/compose/${a.action}`);
      assert.equal(status, 200, a.action);
    }
  });

  it("refuses to send an action to a participant in the wrong role", async () => {
    const r = await call("POST", "/control/send", { action: "quote_request", to: "demo-investor-app.example.in" });
    assert.equal(r.status, 400);
    assert.match(String(r.body["error"]), /goes to a DEPOSIT_ISSUER/);
  });
});

describe("the control API is guarded", () => {
  const bare = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
    request({ method, url: `${pg.origin}${path}`, insecureTls: true, headers: { "content-type": "application/json", ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

  it("refuses every control call without the token, or with a wrong one", async () => {
    for (const [method, path] of [["GET", "/control/participants"], ["GET", "/control/exchanges"], ["POST", "/control/clock"], ["POST", "/control/send"], ["GET", "/control/report?participant=x"]] as const) {
      assert.equal((await bare(method, path, {}, method === "POST" ? {} : undefined)).status, 401, `${method} ${path} without a token`);
      assert.equal((await bare(method, path, { "x-fd-control-token": "0".repeat(64) }, method === "POST" ? {} : undefined)).status, 401, `${method} ${path} with a wrong token`);
    }
  });

  it("leaves the public description and the Registry lookup open", async () => {
    assert.equal((await bare("GET", "/control/info")).status, 200);
    assert.equal((await bare("POST", "/registry/v2.0/lookup", {}, { subscriber_id: "issuer.fd-workbench.local" })).status, 200);
  });

  it("accepts the token as ?token= (for an EventSource or a link)", async () => {
    assert.equal((await bare("GET", `/control/exchanges?token=${pg.controlToken}`)).status, 200);
  });

  it("embeds the token in the console only for a browser on this machine", async () => {
    const page = await bare("GET", "/");
    assert.ok(page.body.includes(pg.controlToken), "the test connects over loopback");
    assert.ok(!page.body.includes("__FD_CONTROL_TOKEN__"));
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
