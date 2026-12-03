import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify } from "node:crypto";
import type { KeyObject } from "node:crypto";

/**
 * ONDC signing, as ONDC's official SDK (ondc-crypto-sdk-nodejs 2.1.1) does it, and as the FD
 * spec inherits it unchanged:
 *
 *   digest         BLAKE2b, 64-byte output, of the raw body bytes; standard Base64 with padding
 *   signing string "(created): <created>\n(expires): <expires>\ndigest: BLAKE-512=<digest>"
 *   signature      Ed25519 (detached) over the signing string's UTF-8 bytes; standard Base64
 *
 * Keys travel in libsodium's encoding, as the SDK and the Registry use them: the private key is
 * Base64 of the 64-byte secret key (32-byte seed followed by the 32-byte public key), the
 * public key Base64 of its raw 32 bytes. Verified byte for byte against the SDK in
 * test/vectors/ondc-sdk-2.1.1.json.
 */

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface KeyPair {
  /** Base64 of the 64-byte libsodium secret key (seed ‖ public key). */
  privateKey: string;
  /** Base64 of the raw 32-byte public key. */
  publicKey: string;
}

export class KeyFormatError extends Error {}

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function strictB64(text: string, expectedLength: number, what: string): Buffer {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) throw new KeyFormatError(`${what} is not standard Base64`);
  const bytes = Buffer.from(text, "base64");
  if (bytes.length !== expectedLength) throw new KeyFormatError(`${what} is ${bytes.length} bytes, expected ${expectedLength}`);
  return bytes;
}

/** A private KeyObject from a libsodium secret key (64 bytes) or a bare seed (32 bytes). */
export function privateKeyObject(privateKeyB64: string): KeyObject {
  const raw = Buffer.from(privateKeyB64, "base64");
  if (raw.length !== 64 && raw.length !== 32) throw new KeyFormatError(`private key is ${raw.length} bytes, expected 64 (or a 32-byte seed)`);
  strictB64(privateKeyB64, raw.length, "private key");
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, raw.subarray(0, 32)]), format: "der", type: "pkcs8" });
  if (raw.length === 64) {
    // The second half must be the public key of the first; otherwise the key is corrupt.
    const derivedPublic = rawPublicKey(createPublicKey(key));
    if (!derivedPublic.equals(raw.subarray(32))) throw new KeyFormatError("private key's public half does not match its seed");
  }
  return key;
}

export function publicKeyObject(publicKeyB64: string): KeyObject {
  const raw = strictB64(publicKeyB64, 32, "public key");
  return createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: "der", type: "spki" });
}

function rawPublicKey(key: KeyObject): Buffer {
  return (key.export({ format: "der", type: "spki" }) as Buffer).subarray(SPKI_ED25519_PREFIX.length);
}

export function generateKeyPair(): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const seed = (privateKey.export({ format: "der", type: "pkcs8" }) as Buffer).subarray(PKCS8_ED25519_PREFIX.length);
  const pub = rawPublicKey(publicKey);
  return { privateKey: b64(Buffer.concat([seed, pub])), publicKey: b64(pub) };
}

/** BLAKE-512 digest of the raw body, standard Base64. A GET's body is empty. */
export function bodyDigest(body: string | Uint8Array): string {
  return createHash("blake2b512").update(typeof body === "string" ? Buffer.from(body, "utf8") : body).digest("base64");
}

export function signingString(created: string, expires: string, digestB64: string): string {
  return `(created): ${created}\n(expires): ${expires}\ndigest: BLAKE-512=${digestB64}`;
}

export function signString(text: string, privateKeyB64: string): string {
  return edSign(null, Buffer.from(text, "utf8"), privateKeyObject(privateKeyB64)).toString("base64");
}

/** Ed25519 over raw bytes (for example a digest), standard Base64. */
export function signBytes(bytes: Uint8Array, privateKeyB64: string): string {
  return edSign(null, bytes, privateKeyObject(privateKeyB64)).toString("base64");
}

export function verifyBytes(bytes: Uint8Array, signatureB64: string, publicKeyB64: string): boolean {
  let signature: Buffer;
  try {
    signature = strictB64(signatureB64, 64, "signature");
  } catch {
    return false;
  }
  return edVerify(null, bytes, publicKeyObject(publicKeyB64), signature);
}

export function verifyString(text: string, signatureB64: string, publicKeyB64: string): boolean {
  let signature: Buffer;
  try {
    signature = strictB64(signatureB64, 64, "signature");
  } catch {
    return false;
  }
  return edVerify(null, Buffer.from(text, "utf8"), publicKeyObject(publicKeyB64), signature);
}
