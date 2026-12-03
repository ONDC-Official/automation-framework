/**
 * The inbound policy (a deployment's own checks: the workbench's session settings). Without one,
 * the edge's checks are unchanged; with one, the signature check can be switched off for a
 * message, and a policy rejection is a NACK with the code it names, before the handler runs.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { ErrorCodes } from "@ondc-fd/fd-errors";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { FdValidator } from "@ondc-fd/fd-schemas";
import { loadTemplates } from "@ondc-fd/fd-templates";
import { authorizationHeader, generateKeyPair, istTimestamp } from "@ondc-fd/fd-signing";
import { Evidence, FdTransport, MemoryRegistry, request } from "../src/index.ts";
import type { InboundPolicy, JsonObject } from "../src/index.ts";

const now = new Date("2026-09-17T04:48:30.000Z");
const registry = new MemoryRegistry();
const evidence = new Evidence();
const np = generateKeyPair();
const stranger = generateKeyPair();
const wb = generateKeyPair();
let handled = 0;
let origin = "";
let edge: FdTransport;
let policy: InboundPolicy = {};
const server = createServer((req, res) => void edge.handle(req, res, new URL(req.url!, "http://x").pathname.replace("/fd/v0.1", ""), `http://x${req.url}`));

before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  registry.put({ subscriber_id: "np.example.in", ukId: "k1", signing_public_key: np.publicKey, subscriber_url: "https://np.example.in/fd/v0.1" });
  edge = new FdTransport({
    routes: loadRouteTable(),
    validator: new FdValidator(),
    codes: new ErrorCodes(),
    registry,
    identities: { DEPOSIT_ISSUER: { role: "DEPOSIT_ISSUER", subscriberId: "issuer.test.in", uniqueKeyId: "w1", ...wb, uri: `${origin}/fd/v0.1/issuer` } },
    handler: { handle: async () => (handled++, { kind: "async", followUps: [] }) },
    evidence,
    now: () => now,
    // Delegates, so each test sets its own.
    policy: { checkSignature: (m) => policy.checkSignature?.(m) ?? true, check: async (m) => policy.check?.(m) },
  });
});
after(() => new Promise<void>((r) => server.close(() => r())));

let n = 0;
function message(): string {
  const body = structuredClone(loadTemplates().templates["application_create"]!.request!.body) as JsonObject;
  body["context"] = { domain: "ONDC:FIS14:FD", location: { country: { code: "IND" }, city: { code: "*" } }, version: "0.1.4", action: "application_create", bap_id: "np.example.in", bap_uri: "https://np.example.in/fd/v0.1", bpp_id: "issuer.test.in", bpp_uri: "https://issuer.test.in/fd/v0.1/issuer", transaction_id: "6a0b6b2e-64c4-4c8a-9b2a-3f6f1c2d55aa", message_id: `2f1d4a77-9ac0-4f52-b0c1-6f7b39a8f2${String(++n).padStart(2, "0")}`, timestamp: istTimestamp(now), ttl: "PT30S" };
  return JSON.stringify(body);
}
const send = (raw: string, key: string | null = np.privateKey) =>
  request({ method: "POST", url: `${origin}/fd/v0.1/issuer/applications`, body: raw, headers: { "content-type": "application/json", ...(key ? { authorization: authorizationHeader({ body: raw, privateKey: key, subscriberId: "np.example.in", uniqueKeyId: "k1", created: Math.floor(now.getTime() / 1000) }) } : {}) } });
const codeOf = (body: string) => (JSON.parse(body) as { error?: { code: string; fieldPath?: string } }).error;

describe("the inbound policy", () => {
  it("with the signature check on (the default), a wrong signature is refused", async () => {
    policy = {};
    const r = await send(message(), stranger.privateKey);
    assert.equal(codeOf(r.body)?.code, "FD-PROTOCOL-9103");
  });

  it("with it off, a wrong or missing signature is accepted, and the evidence says it was not checked", async () => {
    policy = { checkSignature: () => false };
    const before = handled;
    assert.equal((await send(message(), stranger.privateKey)).status, 202);
    assert.equal((await send(message(), null)).status, 202, "no Authorization header: the sender is the context's bap_id");
    assert.equal(handled, before + 2);
    assert.ok(evidence.since(0).at(-1)!.findings.some((f) => f.code === "SIGNATURE_NOT_CHECKED"));
  });

  it("a policy rejection is a NACK with the code it names and its field, and the handler never runs", async () => {
    let asked: { action: string; signer: string } | undefined;
    policy = { check: async (m) => ((asked = { action: m.route.action, signer: m.signerId }), { transport: "MESSAGE_EXPIRED", message: "stale context timestamp", fieldPath: "/context/timestamp" }) };
    const before = handled;
    const r = await send(message());
    assert.deepEqual(codeOf(r.body), { ...codeOf(r.body), code: "FD-PROTOCOL-9105", fieldPath: "/context/timestamp" });
    assert.deepEqual(asked, { action: "application_create", signer: "np.example.in" });
    assert.equal(handled, before);
  });

  it("FLOW_STOPPED_AFTER_NACK is a catalogued transport code", async () => {
    policy = { check: async () => ({ transport: "FLOW_STOPPED_AFTER_NACK", message: "flow history already has a failed response" }) };
    assert.equal(codeOf((await send(message())).body)?.code, "FD-PROTOCOL-9112");
  });
});
