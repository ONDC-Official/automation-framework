import assert from "node:assert/strict";
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  authorizationHeader,
  bodyDigest,
  generateKeyPair,
  KeyFormatError,
  messageValidity,
  parseAuthorization,
  parseDuration,
  privateKeyObject,
  signingString,
  verifyAuthorization,
  istTimestamp,
} from "../src/index.ts";

interface Vector {
  seedHex: string;
  body: string;
  created: string;
  expires: string;
  publicKey: string;
  subscriberId: string;
  uniqueKeyId: string;
  signingString: string;
  authorization: string;
}
const raw = JSON.parse(readFileSync(new URL("./vectors/ondc-sdk-2.1.1.json", import.meta.url), "utf8")) as { vectors: Vector[] };
/** The libsodium secret key: the 32-byte seed followed by its public key. Derived, never stored. */
const vectors = raw.vectors.map((v) => ({ ...v, privateKey: Buffer.concat([Buffer.from(v.seedHex, "hex"), Buffer.from(v.publicKey, "base64")]).toString("base64") }));

describe("signing matches ONDC's official SDK (ondc-crypto-sdk-nodejs 2.1.1) byte for byte", () => {
  it("has the vectors, and stores no private key", () => {
    assert.equal(vectors.length, 3);
    for (const v of raw.vectors) assert.equal((v as unknown as Record<string, unknown>)["privateKey"], undefined);
  });
  it("each seed yields its stored public key, so the derived private key is the SDK's", () => {
    for (const v of vectors) {
      const pub = createPublicKey(privateKeyObject(Buffer.from(v.seedHex, "hex").toString("base64")));
      assert.equal((pub.export({ format: "der", type: "spki" }) as Buffer).subarray(12).toString("base64"), v.publicKey);
    }
  });
  for (const v of vectors) {
    const label = v.body === "" ? "empty body (a GET)" : JSON.stringify(v.body).slice(0, 30);
    it(`signing string — ${label}`, () => {
      assert.equal(signingString(v.created, v.expires, bodyDigest(v.body)), v.signingString);
    });
    it(`Authorization header — ${label}`, () => {
      const header = authorizationHeader({
        body: v.body,
        privateKey: v.privateKey,
        subscriberId: v.subscriberId,
        uniqueKeyId: v.uniqueKeyId,
        created: Number(v.created),
        expires: Number(v.expires),
      });
      assert.equal(header, v.authorization);
    });
    it(`verifies the SDK's header — ${label}`, async () => {
      const r = await verifyAuthorization({
        header: v.authorization,
        body: v.body,
        publicKeyFor: async () => v.publicKey,
        now: Number(v.created) + 1,
      });
      assert.equal(r.ok, true, JSON.stringify(r));
    });
  }
  it("accepts a seed-only private key and refuses a corrupt one", () => {
    const v = vectors[0]!;
    const seedOnly = Buffer.from(v.privateKey, "base64").subarray(0, 32).toString("base64");
    assert.ok(privateKeyObject(seedOnly));
    const corrupt = Buffer.from(v.privateKey, "base64");
    corrupt[40] = corrupt[40]! ^ 0xff;
    assert.throws(() => privateKeyObject(corrupt.toString("base64")), KeyFormatError);
  });
});

describe("verifyAuthorization", () => {
  const kp = generateKeyPair();
  const body = '{"context":{"action":"quote_request"}}';
  const created = 1_758_084_510;
  const header = authorizationHeader({ body, privateKey: kp.privateKey, subscriberId: "fd.np.in", uniqueKeyId: "k9", created, expires: created + 60 });
  const lookup = async (s: string, k: string) => (s === "fd.np.in" && k === "k9" ? kp.publicKey : undefined);
  const verify = (over: Partial<Parameters<typeof verifyAuthorization>[0]>) =>
    verifyAuthorization({ header, body, publicKeyFor: lookup, now: created + 5, ...over });

  it("accepts a good signature", async () => assert.equal((await verify({})).ok, true));
  it("refuses a changed body", async () => assert.deepEqual(failure(await verify({ body: body + " " })), "BAD_SIGNATURE"));
  it("refuses an expired header", async () => assert.equal(failure(await verify({ now: created + 61 })), "EXPIRED"));
  it("refuses a header created in the future", async () => assert.equal(failure(await verify({ now: created - 120 })), "NOT_YET_VALID"));
  it("refuses an unknown key", async () => assert.equal(failure(await verify({ publicKeyFor: async () => undefined })), "UNKNOWN_KEY"));
  it("refuses another key's signature", async () => {
    const other = generateKeyPair();
    assert.equal(failure(await verify({ publicKeyFor: async () => other.publicKey })), "BAD_SIGNATURE");
  });
  it("refuses a missing or malformed header", async () => {
    assert.equal(failure(await verify({ header: undefined })), "MALFORMED");
    assert.equal(failure(await verify({ header: "Bearer x" })), "MALFORMED");
  });
  it("refuses another algorithm", async () => assert.equal(failure(await verify({ header: header.replace('algorithm="ed25519"', 'algorithm="rsa"') })), "ALGORITHM"));
  it("refuses another headers list", async () => assert.equal(failure(await verify({ header: header.replace("(created) (expires) digest", "(created) digest") })), "HEADERS"));
  it("accepts the spec prose's headers spelling and spaces after commas", async () => {
    const variant = header.replace("(created) (expires) digest", "(created)(expires)digest").replaceAll('",', '", ');
    assert.equal((await verify({ header: variant })).ok, true);
  });
  it("parses keyId into subscriber and key", () => {
    const p = parseAuthorization(header);
    assert.deepEqual([p.subscriberId, p.uniqueKeyId], ["fd.np.in", "k9"]);
  });
});

const failure = (r: Awaited<ReturnType<typeof verifyAuthorization>>) => (r.ok ? "OK" : r.failure);

describe("message validity", () => {
  it("parses the spec's ttl examples", () => {
    assert.equal(parseDuration("PT30S").seconds, 30);
    assert.equal(parseDuration("PT5M").minutes, 5);
    assert.throws(() => parseDuration("P"));
    assert.throws(() => parseDuration("PT"));
  });
  it("is valid within timestamp + ttl and expired after", () => {
    const ts = "2026-09-17T10:18:30.000+05:30";
    const start = new Date(ts);
    assert.equal(messageValidity(ts, "PT30S", new Date(start.getTime() + 29_000)).ok, true);
    const late = messageValidity(ts, "PT30S", new Date(start.getTime() + 31_000));
    assert.equal(late.ok ? "OK" : late.reason, "EXPIRED");
  });
  it("refuses a timestamp without an offset", () => {
    const r = messageValidity("2026-09-17T10:18:30", "PT30S");
    assert.equal(r.ok ? "OK" : r.reason, "MALFORMED");
  });
  it("formats IST timestamps the way the examples do", () => {
    assert.equal(istTimestamp(new Date("2026-09-17T04:48:30.000Z")), "2026-09-17T10:18:30.000+05:30");
  });
});
