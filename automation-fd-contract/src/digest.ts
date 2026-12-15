/**
 * The quote terms digest and its signature (TermsDigest, Quote.signature).
 *
 * 1. Keep exactly the quote's binding members, where present (`TERMS_DIGEST_BINDING_FIELDS`).
 * 2. Serialise with the JSON Canonicalization Scheme (RFC 8785), UTF-8.
 * 3. Hash with BLAKE2b-512.
 * 4. Base64-encode (RFC 4648 §4, with padding).
 *
 * The issuer signs the digest with Ed25519 under the key named by `signatureKeyId`
 * (`<subscriber_id>|<unique_key_id>|ed25519`), resolved through the ONDC Registry. Key
 * resolution is the caller's: these functions take the raw public key.
 */
import sodium from "libsodium-wrappers";
import { canonicalize, CanonicalizationError } from "./jcs.js";
import { isRecord } from "./json.js";

/** TermsDigest.description, step 1 — the members of a `Quote` the digest covers, in spec order. */
export const TERMS_DIGEST_BINDING_FIELDS = [
  "quoteId",
  "issuerSubscriberId",
  "schemeId",
  "rateCardId",
  "requestedAmount",
  "tenure",
  "payoutFrequency",
  "customerCategory",
  "interestRate",
  "effectiveYield",
  "projectedMaturityDate",
  "projectedMaturityAmount",
  "interestScheduleProjection",
  "taxProjection",
  "prematureWithdrawalTerms",
  "partialWithdrawalTerms",
  "validFrom",
  "validTill",
  "bindingConditions",
  "previousQuoteId",
] as const;

export const TERMS_DIGEST_ALGORITHM = "BLAKE2B-512-JCS";

export interface TermsDigest {
  algorithm: typeof TERMS_DIGEST_ALGORITHM;
  /** Base64 (with padding) of the 64-byte digest. */
  value: string;
}

/**
 * What the signature is computed over. The spec says "the raw bytes of `termsDigest.value`"
 * (Quote.signature), which reads two ways: `digest` — the 64 bytes the base64 value encodes
 * (the default here) — or `base64-text` — the UTF-8 bytes of the base64 string itself.
 */
export type SignedBytes = "digest" | "base64-text";

export class DigestError extends Error {
  override name = "DigestError";
}

let ready: Promise<typeof sodium> | undefined;

/** libsodium, initialised once. */
export function sodiumReady(): Promise<typeof sodium> {
  ready ??= sodium.ready.then(() => sodium);
  return ready;
}

/** The binding members of a quote, exactly as issued (absent members stay absent). */
export function bindingFields(quote: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(quote)) throw new DigestError("a quote must be an object");
  const out: Record<string, unknown> = {};
  for (const key of TERMS_DIGEST_BINDING_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(quote, key) && quote[key] !== undefined) out[key] = quote[key];
  }
  return out;
}

/** RFC 8785 canonical JSON of any JSON value. */
export function jcs(value: unknown): string {
  let text: string | undefined;
  try {
    text = canonicalize(value);
  } catch (e) {
    if (e instanceof CanonicalizationError) throw new DigestError(e.message);
    throw e;
  }
  if (text === undefined) throw new DigestError("value has no JSON representation");
  return text;
}

/** RFC 8785 canonical form of a quote's binding members — the bytes the digest is over. */
export function canonicalTerms(quote: Record<string, unknown>): string {
  return jcs(bindingFields(quote));
}

/** BLAKE2b-512 (unkeyed, 64-byte output) — the BLAKE-512 of the ONDC body digest. */
export async function blake2b512(data: Uint8Array | string): Promise<Uint8Array> {
  const s = await sodiumReady();
  return s.crypto_generichash(64, typeof data === "string" ? s.from_string(data) : data, null);
}

/** Computes a quote's `termsDigest`. */
export async function computeTermsDigest(quote: Record<string, unknown>): Promise<TermsDigest> {
  const digest = await blake2b512(canonicalTerms(quote));
  return { algorithm: TERMS_DIGEST_ALGORITHM, value: Buffer.from(digest).toString("base64") };
}

/** True when the quote's `termsDigest` is the digest of its binding members. */
export async function verifyTermsDigest(quote: Record<string, unknown>): Promise<boolean> {
  const stated = quote.termsDigest;
  if (!isRecord(stated) || stated.algorithm !== TERMS_DIGEST_ALGORITHM || typeof stated.value !== "string") return false;
  return (await computeTermsDigest(quote)).value === stated.value;
}

function decodeBase64Strict(text: string, what: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) throw new DigestError(`${what} is not padded base64 (RFC 4648 §4)`);
  return new Uint8Array(Buffer.from(text, "base64"));
}

function signedBytes(digestValue: string, mode: SignedBytes): Uint8Array {
  if (mode === "base64-text") return new TextEncoder().encode(digestValue);
  const bytes = decodeBase64Strict(digestValue, "termsDigest.value");
  if (bytes.length !== 64) throw new DigestError(`termsDigest.value decodes to ${bytes.length} bytes, not 64`);
  return bytes;
}

function keyBytes(key: Uint8Array | string, lengths: number[], what: string): Uint8Array {
  const bytes = typeof key === "string" ? decodeBase64Strict(key, what) : key;
  if (!lengths.includes(bytes.length)) throw new DigestError(`${what} is ${bytes.length} bytes, not ${lengths.join(" or ")}`);
  return bytes;
}

/**
 * Signs a terms digest with an Ed25519 key — the issuer's side, for a mock issuer and tests.
 * `privateKey` is a 32-byte seed or a 64-byte libsodium secret key, raw or base64.
 */
export async function signTermsDigest(digestValue: string, privateKey: Uint8Array | string, opts: { signedBytes?: SignedBytes } = {}): Promise<string> {
  const s = await sodiumReady();
  let secret = keyBytes(privateKey, [32, 64], "private key");
  if (secret.length === 32) secret = s.crypto_sign_seed_keypair(secret).privateKey;
  const signature = s.crypto_sign_detached(signedBytes(digestValue, opts.signedBytes ?? "digest"), secret);
  return Buffer.from(signature).toString("base64");
}

/**
 * Verifies `quote.signature` over `quote.termsDigest.value` with the issuer's Ed25519 public
 * key (32 bytes, raw or base64 — the Registry's `signing_public_key`). Returns false for a
 * bad signature and for a signature or digest that is malformed. It does not recompute the
 * digest: use `verifyTermsDigest` for that.
 */
export async function verifyQuoteSignature(
  quote: Record<string, unknown>,
  publicKey: Uint8Array | string,
  opts: { signedBytes?: SignedBytes } = {},
): Promise<boolean> {
  const s = await sodiumReady();
  const key = keyBytes(publicKey, [32], "public key");
  const digest = isRecord(quote.termsDigest) ? quote.termsDigest.value : undefined;
  if (typeof digest !== "string" || typeof quote.signature !== "string") return false;
  let message: Uint8Array;
  let signature: Uint8Array;
  try {
    message = signedBytes(digest, opts.signedBytes ?? "digest");
    signature = decodeBase64Strict(quote.signature, "signature");
  } catch {
    return false;
  }
  if (signature.length !== 64) return false;
  return s.crypto_sign_verify_detached(signature, message, key);
}

/** Splits an ONDC keyId `<subscriber_id>|<unique_key_id>|ed25519`. */
export function parseSignatureKeyId(keyId: string): { subscriberId: string; uniqueKeyId: string; algorithm: "ed25519" } {
  const match = /^([^|]+)\|([^|]+)\|ed25519$/.exec(keyId);
  if (!match?.[1] || !match[2]) throw new DigestError(`signatureKeyId ${keyId} is not <subscriber_id>|<unique_key_id>|ed25519`);
  return { subscriberId: match[1], uniqueKeyId: match[2], algorithm: "ed25519" };
}
