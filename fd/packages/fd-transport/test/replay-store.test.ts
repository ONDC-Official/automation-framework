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
import type { JsonObject } from "../src/index.ts";

let now = new Date("2026-09-17T04:48:30.000Z");
const routes = loadRouteTable();
const registry = new MemoryRegistry();
const evidence = new Evidence();
const np = generateKeyPair();
const wb = generateKeyPair();
let handled = 0;
let origin = "";
let edge: FdTransport;
const server = createServer((req, res) => void edge.handle(req, res, new URL(req.url!, "http://x").pathname.replace("/fd/v0.1", ""), `http://x${req.url}`));

before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  registry.put({ subscriber_id: "np.example.in", ukId: "k1", signing_public_key: np.publicKey, subscriber_url: "https://np.example.in/fd/v0.1" });
  edge = new FdTransport({
    routes,
    validator: new FdValidator(),
    codes: new ErrorCodes(),
    registry,
    identities: { DEPOSIT_ISSUER: { role: "DEPOSIT_ISSUER", subscriberId: "issuer.test.in", uniqueKeyId: "w1", ...wb, uri: `${origin}/fd/v0.1/issuer` } },
    handler: { handle: async () => (handled++, { kind: "async", followUps: [] }) },
    evidence,
    now: () => now,
  });
});
after(() => new Promise<void>((r) => server.close(() => r())));

function message(): string {
  const body = structuredClone(loadTemplates().templates["application_create"]!.request!.body) as JsonObject;
  body["context"] = {
    domain: "ONDC:FIS14:FD",
    location: { country: { code: "IND" }, city: { code: "*" } },
    version: "0.1.4",
    action: "application_create",
    bap_id: "np.example.in",
    bap_uri: "https://np.example.in/fd/v0.1",
    bpp_id: "issuer.test.in",
    bpp_uri: "https://issuer.test.in/fd/v0.1/issuer",
    transaction_id: "6a0b6b2e-64c4-4c8a-9b2a-3f6f1c2d55aa",
    message_id: "2f1d4a77-9ac0-4f52-b0c1-6f7b39a8f201",
    timestamp: istTimestamp(now),
    ttl: "PT30S",
  };
  return JSON.stringify(body);
}
const send = (raw: string) =>
  request({
    method: "POST",
    url: `${origin}/fd/v0.1/issuer/applications`,
    body: raw,
    headers: { "content-type": "application/json", authorization: authorizationHeader({ body: raw, privateKey: np.privateKey, subscriberId: "np.example.in", uniqueKeyId: "k1", created: Math.floor(now.getTime() / 1000) }) },
  });

describe("the replay store", () => {
  const raw = message();

  it("replays a copy inside the message's validity, with no second effect", async () => {
    const first = await send(raw);
    assert.equal(first.status, 202, first.body);
    const copy = await send(raw);
    assert.equal(copy.body, first.body);
    assert.equal(handled, 1, "the handler ran once");
    assert.equal(edge.replayStoreSize(), 1);
  });

  it("drops the record once timestamp + ttl (+ skew) has passed", () => {
    now = new Date(now.getTime() + 31_000 + 31_000);
    assert.equal(edge.replayStoreSize(), 0);
  });

  it("and a copy after that is refused as expired — still no second effect", async () => {
    const late = await send(raw);
    const b = JSON.parse(late.body) as { error?: { code: string } };
    assert.equal(b.error?.code, "FD-PROTOCOL-9105");
    assert.equal(handled, 1);
  });
});
