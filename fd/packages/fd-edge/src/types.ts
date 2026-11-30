import type { Role, Route } from "@ondc-fd/fd-routes";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type JsonObject = { [k: string]: Json };

export const DOMAIN = "ONDC:FIS14:FD";
/** Path prefix under a participant's origin, as the spec's `servers` give it. */
export const FD_BASE_PATH = "/fd/v0.1";
/** One URL segment per role the workbench can play: `<origin>/fd/v0.1/<segment>`. */
export const ROLE_SEGMENTS: Record<string, Role> = { issuer: "DEPOSIT_ISSUER", index: "INDEX", "investor-app": "INVESTOR_APP" };
export const SEGMENT_OF: Record<Role, string> = { DEPOSIT_ISSUER: "issuer", INDEX: "index", INVESTOR_APP: "investor-app" };
/** The FD message size limit (Document): 8 MiB. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

/** A participant identity the workbench signs as. */
export interface Identity {
  role: Role;
  subscriberId: string;
  uniqueKeyId: string;
  /** Base64 libsodium secret key (64 bytes). */
  privateKey: string;
  /** Base64 raw public key (32 bytes). */
  publicKey: string;
  /** This role's registered base URI: `<origin>/fd/v0.1/<segment>`. The `bap_uri` / `bpp_uri` it uses. */
  uri: string;
}

/** A Registry record, as `/lookup` answers it. */
export interface RegistryRecord {
  subscriber_id: string;
  ukId: string;
  signing_public_key: string;
  subscriber_url?: string;
  type?: string;
  domain?: string;
  status?: string;
}

/**
 * A deployment's own checks on inbound messages, beyond the edge's: the workbench's session
 * settings (signature checks on or off, protocol rules, time and history checks), as the
 * Beckn workbench applies them to a session's messages. Undefined: the edge's checks only.
 */
export interface InboundPolicy {
  /** Whether the signature of this message is checked. `claimed` is the keyId's subscriber, `context` the body's (absent for a GET). */
  checkSignature?(m: { receiver: Identity; claimed: string | undefined; context: JsonObject | undefined }): boolean | Promise<boolean>;
  /** After the edge's own checks pass, before the simulator decides: a rejection by transport-code name, or undefined. */
  check?(m: { receiver: Identity; route: Route; body: JsonObject; context: JsonObject; signerId: string }): Promise<PolicyRejection | undefined>;
}
export interface PolicyRejection {
  /** A transport code's name in the error catalogue (SCHEMA_VIOLATION, MESSAGE_EXPIRED, FLOW_STOPPED_AFTER_NACK…). */
  transport: string;
  message: string;
  fieldPath?: string;
}

/** What the edge hands the simulator for an inbound message that passed every check. */
export interface InboundMessage {
  receiver: Identity;
  route: Route;
  params: Record<string, string>;
  /** Query parameters (e.g. `asOf` on deposit_accrual_read). */
  query: Record<string, string>;
  /** Parsed body; for a GET, null. */
  body: JsonObject | null;
  /** The authenticated signer. */
  signer: { subscriberId: string; uniqueKeyId: string; record: RegistryRecord };
}

/** Something the simulator wants the edge to send later: a callback, webhook or request. */
export interface OutboundPlan {
  action: string;
  /** The receiver's base URI (`bap_uri` for a callback). */
  toUri: string;
  /** The receiver's subscriber_id, for `bap_id` / `bpp_id`. */
  toSubscriberId: string;
  body: JsonObject;
  params?: Record<string, string>;
  /** Query parameters, for a GET read. */
  query?: Record<string, string>;
  /** For a callback: the request being answered. */
  inReplyTo?: { messageId: string; transactionId: string; context: JsonObject };
  delayMs?: number;
  /** A deliberate deviation, for scenarios that test how the counterparty rejects it. */
  fault?: OutboundFault;
  /**
   * An edit that keeps the message conforming (a pinned message_id, say): applied to the built
   * body before the workbench's own schema check, which still runs. Recorded as `edit`, never as a fault.
   */
  edit?: { label: string; apply: (body: JsonObject) => void };
}

/**
 * A deliberate deviation applied to an outbound message. `beforeSigning` edits the built body
 * (context included) and the workbench then skips its own schema check, since the message is
 * meant to be wrong; `afterSigning` changes the bytes sent after the signature was made over the
 * original. The fault's label is kept in the evidence.
 */
export interface OutboundFault {
  label: string;
  beforeSigning?: (body: JsonObject) => void;
  afterSigning?: (raw: string) => string;
}

export type InboundOutcome =
  | { kind: "sync"; body: JsonObject }
  | { kind: "async"; followUps: OutboundPlan[] }
  | { kind: "received"; followUps?: OutboundPlan[] }
  /** A SYNC action the workbench rejects on its business rules: a NACK with this catalogued code. */
  | { kind: "nack"; code: string; message: string; fieldPath?: string };

export interface InboundHandler {
  handle(msg: InboundMessage): Promise<InboundOutcome>;
}

export interface Finding {
  severity: "error" | "warning" | "info";
  /** A catalogue code where the finding is a rejection, else a short tag. */
  code: string;
  message: string;
  fieldPath?: string;
}
