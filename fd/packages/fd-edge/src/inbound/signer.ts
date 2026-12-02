/**
 * Inbound stage: who sent the message. The signature is verified over the raw bytes as received,
 * with the signer's key from the Registry. A session may turn the check off (header validation);
 * the sender is then who the keyId, or else the context, says it is.
 */
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import type { Route } from "@ondc-fd/fd-routes";
import { verifyAuthorization } from "@ondc-fd/fd-wire";
import type { Registry } from "../registry.ts";
import type { Finding, Identity, InboundPolicy, JsonObject, RegistryRecord } from "../types.ts";
import { Rejection } from "./rejection.ts";

export interface Signer {
  subscriberId: string;
  uniqueKeyId: string;
  record: RegistryRecord;
}

export interface SignerInput {
  route: Route;
  receiver: Identity;
  authorization: string | undefined;
  raw: Buffer;
  /** The keyId's subscriber, before verification. */
  claimed: string | undefined;
  /** The body's context (absent for a GET). */
  context: JsonObject | undefined;
  findings: Finding[];
  /** Told the Registry record the key was looked up from, even when verification then fails. */
  onRecord: (r: RegistryRecord | undefined) => void;
}

export interface SignerDeps {
  codes: ErrorCodes;
  registry: Registry;
  policy?: InboundPolicy;
  skewSeconds: number;
  now: () => Date;
}

/** The authenticated signer, and whether the signature was verified. Throws a Rejection otherwise. */
export async function identifySigner(m: SignerInput, d: SignerDeps): Promise<{ signer: Signer; verified: boolean }> {
  const checkSignature = d.policy?.checkSignature ? await d.policy.checkSignature({ receiver: m.receiver, claimed: m.claimed, context: m.context }) : true;
  let record: RegistryRecord | undefined;
  const verdict = await verifyAuthorization({
    header: m.authorization,
    body: m.raw,
    skewSeconds: d.skewSeconds,
    now: Math.floor(d.now().getTime() / 1000),
    publicKeyFor: async (sub, uk) => {
      record = await d.registry.lookup(sub, uk);
      m.onRecord(record);
      return record?.signing_public_key;
    },
  });
  if (verdict.ok) return { signer: { subscriberId: verdict.parts.subscriberId, uniqueKeyId: verdict.parts.uniqueKeyId, record: record! }, verified: true };
  if (!checkSignature) {
    const isOnMsg = m.route.action.startsWith("on_");
    const claimedId = m.claimed ?? (m.context ? String(m.context[isOnMsg ? "bpp_id" : "bap_id"] ?? "") : "");
    if (!claimedId) throw new Rejection(d.codes.transport("SIGNATURE_INVALID"), `${verdict.failure}: ${verdict.detail}; and no sender is named`);
    const known = await d.registry.lookup(claimedId).catch(() => undefined);
    m.findings.push({ severity: "info", code: "SIGNATURE_NOT_CHECKED", message: `header validation is off for this session; the signature was not checked (${verdict.failure})` });
    return { signer: { subscriberId: claimedId, uniqueKeyId: known?.ukId ?? "", record: known ?? { subscriber_id: claimedId, ukId: "", signing_public_key: "" } }, verified: false };
  }
  const code = verdict.failure === "UNKNOWN_KEY" ? d.codes.transport("SUBSCRIBER_NOT_REGISTERED") : d.codes.transport("SIGNATURE_INVALID");
  throw new Rejection(code, `${verdict.failure}: ${verdict.detail}`);
}
