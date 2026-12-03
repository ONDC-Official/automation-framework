/**
 * FD sessions, as the website's backend opens them: registering the participant with its
 * declaration, the session view (plan, runs, certificates, go-live), the participant's
 * exchanges masked and only its own, and the session kept across a restart.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { request } from "@ondc-fd/fd-transport";
import type { JsonObject } from "@ondc-fd/fd-transport";
import { generateKeyPair } from "@ondc-fd/fd-signing";
import type { Workbench } from "../../src/server.ts";
import { startWorkbench } from "../../src/server.ts";

const stateDir = mkdtempSync(join(tmpdir(), "fd-sessions-"));
let pg: Workbench;
const call = async (method: string, path: string, body?: unknown) => {
  const r = await request({ method, url: `${pg.origin}${path}`, insecureTls: true, headers: { "content-type": "application/json", "x-fd-control-token": pg.controlToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: JSON.parse(r.body || "{}") as JsonObject };
};
after(async () => pg?.close());

const SID = "s3ss10n-Abc_123";
const keys = generateKeyPair();
const declaration = { subscriberId: "app.session-test.in", role: "INVESTOR_APP", legalName: "Session Test Investments", distributionBasis: "AMFI-registered distributor", actionGroups: ["BOOKING"], declarationVersion: "1", declarationEffectiveFrom: "2026-01-01T00:00:00.000+05:30" };
const open = (over: JsonObject = {}) => call("POST", "/control/sessions", { sessionId: SID, userId: "tester", role: "INVESTOR_APP", subscriber_id: "app.session-test.in", ukId: "k1", signing_public_key: keys.publicKey, subscriber_url: "https://app.session-test.in/fd/v0.1", declaration, ...over });

describe("FD sessions", () => {
  it("opens a session, registering the participant with its declaration", async () => {
    pg = await startWorkbench({ stateDir, port: 0 });
    const r = await open();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((r.body["session"] as JsonObject)["participant"], "app.session-test.in");
    assert.ok(pg.registry.all().some((x) => x.subscriber_id === "app.session-test.in"));
  });

  it("refuses a bad session id, a bad declaration, and another participant on the same session", async () => {
    assert.equal((await open({ sessionId: "x" })).status, 400);
    assert.match(String((await open({ sessionId: "other-session-1", declaration: (({ distributionBasis: _d, ...rest }) => rest)(declaration) })).body["error"]), /distributionBasis/);
    assert.equal((await open({ subscriber_id: "someone.else.in", declaration: { ...declaration, subscriberId: "someone.else.in" } })).status, 409);
  });

  it("shows the participant, its plan, its runs in this session, and go-live", async () => {
    const run = await call("POST", "/control/runs", { participant: "app.session-test.in", sessionId: SID });
    assert.equal(run.body["sessionId"], SID);
    const v = (await call("GET", `/control/sessions/${SID}`)).body;
    assert.equal((v["participant"] as JsonObject)["hasDeclaration"], true);
    assert.equal(((v["plan"] as JsonObject)["items"] as unknown[]).length > 0, true);
    assert.deepEqual((v["runs"] as JsonObject[]).map((r) => r["runId"]), [run.body["runId"]]);
    assert.equal((v["goLive"] as JsonObject)["allowed"], false);
    await call("DELETE", `/control/runs/${String(run.body["runId"])}`);
  });

  it("lists only the participant's exchanges, masked", async () => {
    const body = { context: { action: "quote_request" }, message: { parties: [{ identifiers: [{ type: "PAN", value: "ABCPE1234F" }] }] } };
    pg.evidence.record({ direction: "in", role: "DEPOSIT_ISSUER", counterparty: "app.session-test.in", action: "quote_request", method: "POST", url: "/", requestBody: JSON.stringify(body), status: 200, responseBody: "{}", durationMs: 1, findings: [] });
    pg.evidence.record({ direction: "in", role: "DEPOSIT_ISSUER", counterparty: "someone.else.in", action: "quote_request", method: "POST", url: "/", requestBody: "{}", status: 200, responseBody: "{}", durationMs: 1, findings: [] });
    const list = (await call("GET", `/control/sessions/${SID}/exchanges`)).body as unknown as JsonObject[];
    assert.equal(list.length, 1);
    assert.doesNotMatch(String(list[0]!["requestBody"]), /ABCPE1234F/);
  });

  it("needs the control token, and is kept across a restart", async () => {
    const bare = await request({ method: "GET", url: `${pg.origin}/control/sessions/${SID}`, insecureTls: true });
    assert.equal(bare.status, 401);
    await pg.close();
    pg = await startWorkbench({ stateDir, port: 0 });
    const v = await call("GET", `/control/sessions/${SID}`);
    assert.equal(v.status, 200);
    assert.equal((v.body["session"] as JsonObject)["userId"], "tester");
    assert.equal((await call("GET", "/control/sessions/nope-nope-nope")).status, 404);
  });
});

describe("the control token from the environment (deployment)", () => {
  it("is used as given, and refused when shorter than 32 characters", async () => {
    const { loadControlToken, ensureDir } = await import("../../src/state/state-dir.ts");
    const dir = ensureDir(mkdtempSync(join(tmpdir(), "fd-token-")));
    const before = process.env["FD_CONTROL_TOKEN"];
    try {
      process.env["FD_CONTROL_TOKEN"] = "x".repeat(40);
      assert.equal(loadControlToken(dir), "x".repeat(40));
      process.env["FD_CONTROL_TOKEN"] = "short";
      assert.throws(() => loadControlToken(dir), /at least 32/);
    } finally {
      if (before === undefined) delete process.env["FD_CONTROL_TOKEN"];
      else process.env["FD_CONTROL_TOKEN"] = before;
    }
  });

  it("refuses a session that would change a registered participant's role, and keeps its declaration when none is given", async () => {
    const bare = { userId: "tester", subscriber_id: "app.session-test.in", ukId: "k1", signing_public_key: keys.publicKey, subscriber_url: "https://app.session-test.in/fd/v0.1" };
    const asIssuer = await call("POST", "/control/sessions", { ...bare, sessionId: "role-change-0001", role: "DEPOSIT_ISSUER" });
    assert.equal(asIssuer.status, 409);
    assert.match(String(asIssuer.body["error"]), /registered as an investor app/);
    const again = await call("POST", "/control/sessions", { ...bare, sessionId: "no-declaration-0001", role: "INVESTOR_APP" });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    const v = (await call("GET", "/control/sessions/no-declaration-0001")).body;
    assert.equal((v["participant"] as JsonObject)["hasDeclaration"], true);
  });
});
