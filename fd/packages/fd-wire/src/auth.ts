import { bodyDigest, signingString, signString, verifyString } from "./crypto.ts";

/**
 * The ONDC `Authorization` header. Written exactly as the official SDK writes it:
 *
 *   Signature keyId="<subscriber_id>|<unique_key_id>|ed25519",algorithm="ed25519",
 *   created="<unix>",expires="<unix>",headers="(created) (expires) digest",signature="<b64>"
 *
 * (one line, no spaces after the commas). Read leniently: spaces after commas are allowed, and
 * `headers` may be written without spaces — `(created)(expires)digest`, as the FD spec's prose
 * writes it — because the signing string is fixed either way.
 */

export const HEADERS_PARAM = "(created) (expires) digest";
/** The SDK signs for one hour when no expiry is given. */
export const DEFAULT_VALIDITY_SECONDS = 3600;

export interface SignInput {
  body: string | Uint8Array;
  privateKey: string;
  subscriberId: string;
  uniqueKeyId: string;
  /** Unix seconds. Defaults to now. */
  created?: number;
  /** Unix seconds. Defaults to created + 1 hour. */
  expires?: number;
}

export function authorizationHeader(input: SignInput): string {
  const created = input.created ?? Math.floor(Date.now() / 1000);
  const expires = input.expires ?? created + DEFAULT_VALIDITY_SECONDS;
  const toSign = signingString(String(created), String(expires), bodyDigest(input.body));
  const signature = signString(toSign, input.privateKey);
  return (
    `Signature keyId="${input.subscriberId}|${input.uniqueKeyId}|ed25519",algorithm="ed25519",` +
    `created="${created}",expires="${expires}",headers="${HEADERS_PARAM}",signature="${signature}"`
  );
}

export interface AuthorizationParts {
  keyId: string;
  subscriberId: string;
  uniqueKeyId: string;
  algorithm: string;
  created: string;
  expires: string;
  headers: string;
  signature: string;
}

export class AuthorizationParseError extends Error {}

const PARAM = /^\s*([A-Za-z]+)="([^"]*)"\s*(?:,|$)/;

export function parseAuthorization(header: string | undefined): AuthorizationParts {
  if (header === undefined || header.trim() === "") throw new AuthorizationParseError("no Authorization header");
  const trimmed = header.trim();
  if (!trimmed.startsWith("Signature ")) throw new AuthorizationParseError('Authorization does not start with "Signature "');
  let rest = trimmed.slice("Signature ".length);
  const params: Record<string, string> = {};
  while (rest.trim() !== "") {
    const m = PARAM.exec(rest);
    if (!m) throw new AuthorizationParseError(`cannot parse Authorization near: ${rest.slice(0, 40)}`);
    const [, name, value] = m as unknown as [string, string, string];
    if (name in params) throw new AuthorizationParseError(`Authorization repeats ${name}`);
    params[name] = value;
    rest = rest.slice(m[0].length);
  }
  for (const k of ["keyId", "algorithm", "created", "expires", "headers", "signature"]) {
    if (params[k] === undefined) throw new AuthorizationParseError(`Authorization has no ${k}`);
  }
  const keyParts = params["keyId"]!.split("|");
  if (keyParts.length !== 3 || keyParts.some((p) => p === "")) throw new AuthorizationParseError('keyId is not "<subscriber_id>|<unique_key_id>|ed25519"');
  return {
    keyId: params["keyId"]!,
    subscriberId: keyParts[0]!,
    uniqueKeyId: keyParts[1]!,
    algorithm: params["algorithm"]!,
    created: params["created"]!,
    expires: params["expires"]!,
    headers: params["headers"]!,
    signature: params["signature"]!,
  };
}

export type VerifyFailure =
  | "MALFORMED"
  | "ALGORITHM"
  | "HEADERS"
  | "NOT_YET_VALID"
  | "EXPIRED"
  | "UNKNOWN_KEY"
  | "BAD_SIGNATURE";

export type VerifyResult =
  | { ok: true; parts: AuthorizationParts }
  | { ok: false; failure: VerifyFailure; detail: string; parts?: AuthorizationParts };

export interface VerifyInput {
  header: string | undefined;
  /** The raw body bytes as received; empty for a GET. */
  body: string | Uint8Array;
  /** The signer's public key (Base64, 32 bytes), or undefined when the Registry does not know it. */
  publicKeyFor: (subscriberId: string, uniqueKeyId: string) => Promise<string | undefined>;
  /** Unix seconds. Defaults to now. */
  now?: number;
  /** Clock skew tolerated on `created`, seconds. */
  skewSeconds?: number;
}

export async function verifyAuthorization(input: VerifyInput): Promise<VerifyResult> {
  let parts: AuthorizationParts;
  try {
    parts = parseAuthorization(input.header);
  } catch (e) {
    return { ok: false, failure: "MALFORMED", detail: (e as Error).message };
  }
  if (parts.algorithm !== "ed25519" || parts.keyId.split("|")[2] !== "ed25519") {
    return { ok: false, failure: "ALGORITHM", detail: `algorithm is ${parts.algorithm}, keyId ${parts.keyId}`, parts };
  }
  if (parts.headers.replace(/\s+/g, "") !== HEADERS_PARAM.replace(/\s+/g, "")) {
    return { ok: false, failure: "HEADERS", detail: `headers is "${parts.headers}", expected "${HEADERS_PARAM}"`, parts };
  }
  if (!/^[0-9]+$/.test(parts.created) || !/^[0-9]+$/.test(parts.expires)) {
    return { ok: false, failure: "MALFORMED", detail: "created and expires must be Unix seconds", parts };
  }
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const skew = input.skewSeconds ?? 30;
  if (Number(parts.created) > now + skew) return { ok: false, failure: "NOT_YET_VALID", detail: `created ${parts.created} is after now ${now}`, parts };
  if (now > Number(parts.expires)) return { ok: false, failure: "EXPIRED", detail: `expired at ${parts.expires}, now ${now}`, parts };
  const publicKey = await input.publicKeyFor(parts.subscriberId, parts.uniqueKeyId);
  if (publicKey === undefined) {
    return { ok: false, failure: "UNKNOWN_KEY", detail: `no key for ${parts.subscriberId}|${parts.uniqueKeyId} in the Registry`, parts };
  }
  const toVerify = signingString(parts.created, parts.expires, bodyDigest(input.body));
  let valid = false;
  try {
    valid = verifyString(toVerify, parts.signature, publicKey);
  } catch (e) {
    return { ok: false, failure: "UNKNOWN_KEY", detail: `the Registry's key is unusable: ${(e as Error).message}`, parts };
  }
  if (!valid) return { ok: false, failure: "BAD_SIGNATURE", detail: "signature does not verify over the body digest", parts };
  return { ok: true, parts };
}
