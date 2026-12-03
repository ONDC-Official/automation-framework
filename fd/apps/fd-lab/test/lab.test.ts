/**
 * fd-lab plugged into a workbench: the demo end to end over HTTPS, the console, sending by hand,
 * and the control token guarding the lab's endpoints as it guards the workbench's.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { request } from "@ondc-fd/fd-transport";
import type { Workbench } from "@ondc-fd/workbench";
import { startWorkbench } from "@ondc-fd/workbench";
import { labExtension, runDemo } from "../src/index.ts";

const stateDir = mkdtempSync(join(tmpdir(), "fd-lab-test-"));
let pg: Workbench;

before(async () => {
  pg = await startWorkbench({ stateDir, port: 0, callbackDelayMs: 50, extensions: [labExtension()] });
});
after(async () => {
  await pg.close();
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await request({ method, url: `${pg.origin}${path}`, insecureTls: true, headers: { "content-type": "application/json", "x-fd-control-token": pg.controlToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: JSON.parse(res.body) as Record<string, unknown> };
};
const bare = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
  request({ method, url: `${pg.origin}${path}`, insecureTls: true, headers: { "content-type": "application/json", ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

describe("the workbench, end to end over HTTPS", () => {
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

describe("sending by hand", () => {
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

describe("the lab's endpoints are guarded by the workbench's control token", () => {
  it("refuses every lab call without the token, or with a wrong one", async () => {
    for (const [method, path] of [["GET", "/control/exchanges"], ["POST", "/control/clock"], ["POST", "/control/send"], ["GET", "/control/report?participant=x"]] as const) {
      assert.equal((await bare(method, path, {}, method === "POST" ? {} : undefined)).status, 401, `${method} ${path} without a token`);
      assert.equal((await bare(method, path, { "x-fd-control-token": "0".repeat(64) }, method === "POST" ? {} : undefined)).status, 401, `${method} ${path} with a wrong token`);
    }
  });

  it("accepts the token as ?token= (for an EventSource or a link)", async () => {
    assert.equal((await bare("GET", `/control/exchanges?token=${pg.controlToken}`)).status, 200);
  });

  it("embeds the token in the console only for a browser on this machine", async () => {
    const page = await bare("GET", "/");
    assert.equal(page.status, 200);
    assert.ok(page.body.includes(pg.controlToken), "the test connects over loopback");
    assert.ok(!page.body.includes("__FD_CONTROL_TOKEN__"));
  });
});
