/**
 * The session state the engine reads and returns: v0's per-transaction state (quotes,
 * applications, deposits, the replay store…) plus the engine's **ledger** under `engine` — every
 * message observed or sent, the verdicts on the counterparty's requests, consents, payment
 * instructions and the findings so far.
 *
 * `FdState` is a structural superset of `FdTransactionState`, so v0's helpers apply to it. It is
 * plain JSON: `serialiseFdState` writes canonical JSON (sorted keys) that `deserialiseFdState`
 * reads back after checking it.
 */
import { createHash } from "node:crypto";
import { canonicalJson, isJsonValue, isRecord, type JsonObject, type JsonValue } from "../json.js";
import { emptyState, stateProblems, StateError, type FdTransactionState, type Finding } from "../state.js";

export const ENGINE_LEDGER_FORMAT_VERSION = 1;

/** The role the **workbench** plays. The participant under test plays the other side. */
export type EngineRole = "DEPOSIT_ISSUER" | "INVESTOR_APP" | "NETWORK_ADMIN";
export const ENGINE_ROLES: readonly EngineRole[] = ["DEPOSIT_ISSUER", "INVESTOR_APP", "NETWORK_ADMIN"];

/** A participant's endpoint: its Registry `subscriber_id` and its protocol base URI. */
export interface Endpoint {
  subscriberId: string;
  subscriberUri: string;
}

/** The workbench's decision on a request it received (issuer and index roles). */
export interface Verdict {
  accepted: boolean;
  /** Present when refused: the error the callback, or the SYNC NACK, carries. */
  error?: VerdictError;
}

export interface VerdictError {
  code: string;
  message: string;
  fieldPath?: string;
  reference?: string;
  remedy?: string;
}

export interface MessageRecord {
  /** Order in the ledger. */
  seq: number;
  /** `in`: the participant under test sent it. `out`: the workbench sent it. */
  direction: "in" | "out";
  action: string;
  /** `request`: a request, callback or webhook body. `response`: a SYNC answer or an acknowledgement. */
  leg: "request" | "response";
  /** `context.message_id`, or null when the body has none. */
  messageId: string | null;
  /** A callback's `fdEnvelope.inReplyTo`; for a response, the message id of the request it answers. */
  inReplyTo?: string;
  transactionId?: string;
  /** The sender's subscriber id, from the context and the direction. */
  senderId?: string;
  at: string;
  /** sha256 (hex) of the body's canonical JSON. */
  bodyHash: string;
  body: JsonValue;
  pathParams?: Record<string, string>;
  httpStatus?: number;
  /** For a repeat of an earlier message (same message id, same body): that message's `seq`. */
  replayOf?: number;
  /** Issuer and index roles: the verdict on a request received. */
  verdict?: Verdict;
  /** `correlation.applicationId` and `correlation.applicationVersion` as the message carried them. */
  applicationId?: string;
  applicationVersion?: number;
  /** Investor-app role: the refusal the participant must answer this request with. */
  expectError?: string;
}

export interface QuoteMeta {
  /** The value date the quote's projected figures assume. */
  valueDate: string;
  /** The application a re-quote was for. */
  applicationId?: string;
}

export interface EngineLedger {
  formatVersion: typeof ENGINE_LEDGER_FORMAT_VERSION;
  /** Set on first use; a state is bound to the role the workbench played. */
  role: EngineRole | null;
  self: Endpoint | null;
  /** The participant under test. */
  counterparty: Endpoint | null;
  /** The transaction's `bap_*` and `bpp_*` endpoints, once known. They never swap. */
  bap: Endpoint | null;
  bpp: Endpoint | null;
  messages: MessageRecord[];
  /** Consents granted in this transaction, by `consentId`. */
  consents: Record<string, JsonObject>;
  /** Payment instructions, by `paymentInstructionId`, as the issuer last stated them. */
  payments: Record<string, JsonObject>;
  quoteMeta: Record<string, QuoteMeta>;
  /** Investor-app role: per application, the hash of each version's snapshot seen. */
  versionsSeen: Record<string, Record<string, string>>;
  /** Investor-app role: the application id the app minted at selection. */
  mintedApplicationId: string | null;
  /** Drafted expectations, by the message id of the request they concern. */
  expectations: Record<string, string>;
  /**
   * Issuer role: every version of each application's snapshot, by application id and version,
   * so a scenario can deliver an older one late (`staleSnapshot`). Absent in states stored
   * before it existed.
   */
  snapshots?: Record<string, Record<string, JsonObject>>;
  /**
   * Refunds (`Refund`), by `refundId`, as last raised or stated: as issuer, those the workbench
   * raised; as investor app, those the issuer pushed or returned on `payment_read`. Absent in
   * states stored before it existed.
   */
  refunds?: Record<string, JsonObject>;
  /** Every finding so far, in order. */
  findings: Finding[];
}

export interface FdState extends FdTransactionState {
  engine: EngineLedger;
}

export function emptyLedger(): EngineLedger {
  return {
    formatVersion: ENGINE_LEDGER_FORMAT_VERSION,
    role: null,
    self: null,
    counterparty: null,
    bap: null,
    bpp: null,
    messages: [],
    consents: {},
    payments: {},
    quoteMeta: {},
    versionsSeen: {},
    mintedApplicationId: null,
    expectations: {},
    findings: [],
  };
}

/** A fresh session state for a transaction (`transactionId` null: minted on the first draft). */
export function emptyFdState(transactionId: string | null = null): FdState {
  return { ...emptyState(transactionId), engine: emptyLedger() };
}

/** The state with a ledger, adding an empty one to a v0 `emptyState(...)`. Never mutates. */
export function withLedger(state: FdTransactionState | FdState): FdState {
  if (isRecord((state as Partial<FdState>).engine)) return state as FdState;
  return { ...state, engine: emptyLedger() };
}

function endpointProblems(value: unknown, where: string): string[] {
  if (value === null) return [];
  if (!isRecord(value) || typeof value.subscriberId !== "string" || typeof value.subscriberUri !== "string") return [`${where} must be null or {subscriberId, subscriberUri}`];
  return [];
}

/** Structural problems with a would-be session state, or `[]`. */
export function fdStateProblems(value: unknown): string[] {
  const p = stateProblems(value);
  if (!isRecord(value)) return p;
  const ledger = value.engine;
  if (!isRecord(ledger)) return [...p, "engine (the ledger) must be an object"];
  if (ledger.formatVersion !== ENGINE_LEDGER_FORMAT_VERSION) p.push(`engine.formatVersion ${JSON.stringify(ledger.formatVersion)} is not ${ENGINE_LEDGER_FORMAT_VERSION}`);
  if (ledger.role !== null && !ENGINE_ROLES.includes(ledger.role as EngineRole)) p.push(`engine.role ${JSON.stringify(ledger.role)} is not a role`);
  for (const key of ["self", "counterparty", "bap", "bpp"] as const) p.push(...endpointProblems(ledger[key], `engine.${key}`));
  if (!Array.isArray(ledger.messages)) p.push("engine.messages must be an array");
  else
    ledger.messages.forEach((m, i) => {
      if (!isRecord(m) || m.seq !== i || (m.direction !== "in" && m.direction !== "out") || typeof m.action !== "string" || typeof m.bodyHash !== "string") {
        p.push(`engine.messages[${i}] is not a message record in order`);
      }
    });
  for (const key of ["consents", "payments", "quoteMeta", "versionsSeen", "expectations"] as const) {
    if (!isRecord(ledger[key])) p.push(`engine.${key} must be an object`);
  }
  if (ledger.snapshots !== undefined && !isRecord(ledger.snapshots)) p.push("engine.snapshots must be an object when present");
  if (ledger.refunds !== undefined && !isRecord(ledger.refunds)) p.push("engine.refunds must be an object when present");
  if (ledger.mintedApplicationId !== null && typeof ledger.mintedApplicationId !== "string") p.push("engine.mintedApplicationId must be a string or null");
  if (!Array.isArray(ledger.findings)) p.push("engine.findings must be an array");
  return p;
}

/** The session state as canonical JSON (keys sorted, no whitespace), for storage. */
export function serialiseFdState(state: FdState): string {
  const problems = fdStateProblems(state);
  if (problems.length > 0) throw new StateError(`refusing to serialise an invalid session state: ${problems.join("; ")}`);
  return canonicalJson(state);
}

/** Reads a stored session state back. A stored v0 state (no ledger) gets an empty ledger. */
export function deserialiseFdState(text: string): FdState {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    throw new StateError(`stored state is not JSON: ${(e as Error).message}`);
  }
  if (isRecord(value) && !("engine" in value)) value = { ...value, engine: emptyLedger() };
  const problems = fdStateProblems(value);
  if (problems.length > 0) throw new StateError(`stored state is invalid: ${problems.join("; ")}`);
  return value as unknown as FdState;
}

/** sha256 (hex) of a body's canonical JSON. Bodies that differ only in key order hash the same. */
export function bodyHash(body: unknown): string {
  return createHash("sha256").update(canonicalJson(body ?? null), "utf8").digest("hex");
}

/** A plain-JSON copy of a body, for the ledger. */
export function jsonCopy(body: unknown): JsonValue {
  if (body === undefined) return null;
  const copy = structuredClone(body);
  if (!isJsonValue(copy)) throw new StateError("a message body must be plain JSON");
  return copy;
}
