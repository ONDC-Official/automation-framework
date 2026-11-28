/**
 * The ONDC signing scheme, as `components.securitySchemes.ondcSignature` describes it: a
 * BLAKE-512 digest of the raw body, an Ed25519 signature over the
 * `(created) (expires) digest` signing string, sent in an `Authorization: Signature …` header.
 * Keys are in the Registry's form: a Base64 64-byte secret (seed ‖ public key) and a Base64
 * 32-byte public key.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

export interface Keys {
  privateKey: string;
  publicKey: string;
}

export function newKeys(): Keys {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { privateKey: Buffer.concat([seed, pub]).toString("base64"), publicKey: pub.toString("base64") };
}

const privateKeyOf = (b64: string) => createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, Buffer.from(b64, "base64").subarray(0, 32)]), format: "der", type: "pkcs8" });
const publicKeyOf = (b64: string) => createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(b64, "base64")]), format: "der", type: "spki" });

export const bodyDigest = (body: string) => createHash("blake2b512").update(body, "utf8").digest("base64");

export const signingString = (created: string, expires: string, body: string) => `(created): ${created}\n(expires): ${expires}\ndigest: BLAKE-512=${bodyDigest(body)}`;

export function authorization(opts: { body: string; subscriberId: string; uniqueKeyId: string; privateKey: string; created?: number; ttlSeconds?: number }): string {
  const created = String(opts.created ?? Math.floor(Date.now() / 1000));
  const expires = String(Number(created) + (opts.ttlSeconds ?? 3600));
  const signature = sign(null, Buffer.from(signingString(created, expires, opts.body), "utf8"), privateKeyOf(opts.privateKey)).toString("base64");
  return `Signature keyId="${opts.subscriberId}|${opts.uniqueKeyId}|ed25519",algorithm="ed25519",created="${created}",expires="${expires}",headers="(created) (expires) digest",signature="${signature}"`;
}

export interface ParsedAuthorization {
  subscriberId: string;
  uniqueKeyId: string;
  algorithm: string;
  created: string;
  expires: string;
  signature: string;
}

export function parseAuthorization(header: string): ParsedAuthorization {
  if (!header.startsWith("Signature ")) throw new Error("not a Signature header");
  const fields: Record<string, string> = {};
  for (const m of header.slice(10).matchAll(/([a-zA-Z]+)="([^"]*)"/g)) fields[m[1]!] = m[2]!;
  const [subscriberId, uniqueKeyId, alg] = (fields["keyId"] ?? "").split("|");
  if (!subscriberId || !uniqueKeyId || alg !== "ed25519") throw new Error(`bad keyId ${fields["keyId"]}`);
  for (const k of ["algorithm", "created", "expires", "signature"]) if (!fields[k]) throw new Error(`no ${k}`);
  return { subscriberId, uniqueKeyId, algorithm: fields["algorithm"]!, created: fields["created"]!, expires: fields["expires"]!, signature: fields["signature"]! };
}

/** True when `header` is a valid signature of `body` by `publicKey`, inside its window at `nowSeconds`. */
export function verifyAuthorization(header: string, body: string, publicKey: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  let a: ParsedAuthorization;
  try {
    a = parseAuthorization(header);
  } catch {
    return false;
  }
  if (a.algorithm !== "ed25519" || Number(a.created) > nowSeconds + 60 || Number(a.expires) < nowSeconds) return false;
  return verify(null, Buffer.from(signingString(a.created, a.expires, body), "utf8"), publicKeyOf(publicKey), Buffer.from(a.signature, "base64"));
}

/** Ed25519 over raw bytes (the quote signature over the digest bytes). */
export const verifyRaw = (bytes: Buffer, signatureB64: string, publicKey: string) => verify(null, bytes, publicKeyOf(publicKey), Buffer.from(signatureB64, "base64"));
