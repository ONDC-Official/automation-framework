/**
 * The per-transaction state model: what a party holds about one FD transaction
 * (`context.transaction_id`) — quotes, applications, deposits, servicing requests,
 * grievances — and the idempotency replay store.
 *
 * Everything here is plain JSON, so it can be stored in Redis as a string and read back
 * unchanged, and every helper is pure: it returns a new state and never mutates its input.
 * Times are passed in by the caller (ISO 8601 strings); nothing reads a clock.
 */
import { canonicalJson, isJsonValue, isRecord, jsonEqual, type JsonObject, type JsonValue } from "./json.js";

/** A rule violation found while checking a message or a journey. */
export interface Finding {
  /** PRD requirement IDs the broken rule traces to (the route's `x-fd-requirements`). */
  requirementIds: string[];
  /** Stable rule identifier, e.g. `context.action-matches-route`. */
  rule: string;
  /** The registered FD error code a conformant recipient would reject with, where one exists. */
  errorCode?: string;
  /** JSON Pointer into the message body to the offending member. */
  fieldPath?: string;
  /**
   * What the refusal's `error.reference` carries, where the rule names one: the current
   * `applicationVersion` for `FD-PROTOCOL-0011`, the current `quoteId` for `FD-PRODUCT-0011`.
   */
  reference?: string;
  /** Human-readable explanation. */
  detail: string;
  /** `context.message_id` of the message the finding is about. */
  messageId?: string;
  /** The FD action of the message the finding is about. */
  action?: string;
}

export const STATE_FORMAT_VERSION = 1;

export interface QuoteRecord {
  quoteId: string;
  /** `issued` on the issuer's side, `received` on the investor app's. */
  origin: "issued" | "received";
  /**
   * The `Quote` exactly as issued or received. The terms digest is over these values, so a
   * quote is stored as it arrived, never re-serialised.
   */
  quote: JsonObject;
  termsDigest: { algorithm: string; value: string };
  validFrom: string;
  validTill: string;
  issuerSubscriberId?: string;
  previousQuoteId?: string;
  applicationId?: string;
  /** `context.message_id` of the message that carried it. */
  messageId?: string;
  recordedAt: string;
}

export interface ApplicationRecord {
  applicationId: string;
  /** Issuer-assigned `Application.version`; 0 until `application_create` is accepted. */
  version: number;
  /** `ApplicationState`. */
  state: string;
  /**
   * Established fields (FD-IDN-06): key → the value established. Keys are JSON Pointers into
   * the `Application`, with a party addressed by its `partyId` rather than its array index
   * (`/parties/PTY-1/identifiers`), because a party's index can differ between calls.
   * See `ESTABLISHED_FIELDS`.
   */
  established: Record<string, JsonValue>;
  quoteId?: string;
  /** `termsDigest.value` of the application's current quote. */
  quoteDigest?: string;
  /** The investor app that owns the application: `context.bap_id`. */
  bapId: string;
  /** The issuer: `context.bpp_id`. */
  bppId?: string;
  depositId?: string;
  /** The latest whole `Application`, as the issuer last emitted it. */
  snapshot?: JsonObject;
  updatedAt: string;
}

export interface DepositEventRecord {
  eventId: string;
  /** `LifecycleEventType`. */
  eventType: string;
  eventDate: string;
  messageId?: string;
  recordedAt: string;
}

export interface DepositRecord {
  depositId: string;
  applicationId?: string;
  /** `DepositState`. */
  state: string;
  quoteId?: string;
  quoteDigest?: string;
  /** Lifecycle events, in the order recorded; unique by `eventId`. */
  events: DepositEventRecord[];
  snapshot?: JsonObject;
  updatedAt: string;
}

export interface ServicingRequestRecord {
  servicingRequestId: string;
  depositId: string;
  /** `ServicingRequestType`. */
  requestType: string;
  /** `ServicingRequestState`. */
  state: string;
  /** The withdrawal preview the request cites, if any. */
  previewId?: string;
  snapshot?: JsonObject;
  updatedAt: string;
}

export interface GrievanceRecord {
  grievanceId: string;
  subjectType: string;
  subjectRef: string;
  /** `GrievanceState`. */
  state: string;
  snapshot?: JsonObject;
  updatedAt: string;
}

/**
 * Idempotency is scoped by the authenticated sender, recipient and action, together with
 * `message_id` (Context.message_id). The replay store is keyed by all four.
 */
export interface ReplayScope {
  senderId: string;
  recipientId: string;
  action: string;
  messageId: string;
}

export interface ReplayEntry extends ReplayScope {
  /** The original response body, replayed verbatim on a repeat. */
  response: JsonValue;
  /** The original HTTP status (202 for an accepted async request). */
  httpStatus?: number;
  receivedAt: string;
  /** sha256 (hex) of the request body's canonical JSON: a repeat with another body is not a replay. */
  requestBodyHash?: string;
  /** For an asynchronous request: the callback sent in answer, re-sent unchanged on a repeat. */
  callback?: { action: string; body: JsonValue; pathParams: Record<string, string> };
}

export interface FdTransactionState {
  formatVersion: typeof STATE_FORMAT_VERSION;
  transactionId: string | null;
  quotes: Record<string, QuoteRecord>;
  applications: Record<string, ApplicationRecord>;
  deposits: Record<string, DepositRecord>;
  servicingRequests: Record<string, ServicingRequestRecord>;
  grievances: Record<string, GrievanceRecord>;
  /** `replayKey(scope)` → the original response. */
  replay: Record<string, ReplayEntry>;
}

/**
 * The established-field table of `Application` (FD-IDN-06): which fields become fixed when,
 * and the only path that may change them (`null`: not changeable within the application).
 * Pointers use `{partyId}` for any party and `{holder}` for the `HOLDER`.
 */
export const ESTABLISHED_FIELDS: readonly {
  fields: readonly string[];
  establishedWhen: string;
  changeOnlyBy: string | null;
}[] = [
  {
    fields: ["/depositTerms/principal", "/depositTerms/tenure", "/depositTerms/payoutFrequency"],
    establishedWhen: "The quote is issued",
    changeOnlyBy: "A re-quote (quote_request with previousQuoteId)",
  },
  { fields: ["/quoteId", "/quoteDigest"], establishedWhen: "The quote is issued", changeOnlyBy: "A re-quote" },
  { fields: ["/parties/{partyId}/identifiers"], establishedWhen: "The party is first accepted", changeOnlyBy: null },
  {
    fields: ["/parties/{partyId}/name", "/parties/{partyId}/dateOfBirth"],
    establishedWhen: "A COMPLETED KYC assertion covers the party",
    changeOnlyBy: "An issuer-raised ActionRequired naming the fieldPath",
  },
  {
    fields: ["/parties/{holder}/role", "/parties/{holder}/entityClass", "/parties/{holder}/residencyStatus"],
    establishedWhen: "eligibility_check completes",
    changeOnlyBy: null,
  },
  {
    fields: ["/fundingAccount"],
    establishedWhen: "account_link verification succeeds",
    changeOnlyBy: "An issuer-raised ActionRequired of type VERIFY_ACCOUNT",
  },
];

export class StateError extends Error {
  override name = "StateError";
}

export function emptyState(transactionId: string | null = null): FdTransactionState {
  return {
    formatVersion: STATE_FORMAT_VERSION,
    transactionId,
    quotes: {},
    applications: {},
    deposits: {},
    servicingRequests: {},
    grievances: {},
    replay: {},
  };
}

const COLLECTIONS = ["quotes", "applications", "deposits", "servicingRequests", "grievances", "replay"] as const;
const ID_FIELD: Record<(typeof COLLECTIONS)[number], string | null> = {
  quotes: "quoteId",
  applications: "applicationId",
  deposits: "depositId",
  servicingRequests: "servicingRequestId",
  grievances: "grievanceId",
  replay: null,
};

/** Structural problems with a would-be state, or `[]`. */
export function stateProblems(value: unknown): string[] {
  if (!isRecord(value)) return ["the state is not an object"];
  const p: string[] = [];
  if (value.formatVersion !== STATE_FORMAT_VERSION) p.push(`formatVersion ${JSON.stringify(value.formatVersion)} is not ${STATE_FORMAT_VERSION}`);
  if (value.transactionId !== null && typeof value.transactionId !== "string") p.push("transactionId must be a string or null");
  for (const name of COLLECTIONS) {
    const collection = value[name];
    if (!isRecord(collection)) {
      p.push(`${name} must be an object`);
      continue;
    }
    for (const [key, record] of Object.entries(collection)) {
      if (!isRecord(record)) {
        p.push(`${name}.${key} is not an object`);
        continue;
      }
      const idField = ID_FIELD[name];
      if (idField !== null && record[idField] !== key) p.push(`${name}.${key}: ${idField} is ${JSON.stringify(record[idField])}`);
      if (name === "replay" && record.messageId === undefined) p.push(`replay.${key}: messageId is missing`);
      if (name === "replay" && key !== replayKey(record as unknown as ReplayScope)) p.push(`replay.${key}: key does not match its scope`);
      if (name === "applications" && !(Number.isInteger(record.version) && (record.version as number) >= 0)) p.push(`applications.${key}: version must be a non-negative integer`);
      if (name === "deposits" && !Array.isArray(record.events)) p.push(`deposits.${key}: events must be an array`);
    }
  }
  if (!isJsonValue(value)) p.push("the state contains a value that is not plain JSON");
  return p;
}

/** The state as a string for storage: canonical JSON (sorted keys), so equal states serialise identically. */
export function serialiseState(state: FdTransactionState): string {
  const problems = stateProblems(state);
  if (problems.length > 0) throw new StateError(`refusing to serialise an invalid state: ${problems.join("; ")}`);
  return canonicalJson(state);
}

/** Reads a stored state back. Throws `StateError` when the text is not a valid state. */
export function deserialiseState(text: string): FdTransactionState {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    throw new StateError(`stored state is not JSON: ${(e as Error).message}`);
  }
  const problems = stateProblems(value);
  if (problems.length > 0) throw new StateError(`stored state is invalid: ${problems.join("; ")}`);
  return value as FdTransactionState;
}

// ── quotes ──────────────────────────────────────────────────────────────────

/**
 * Adds a quote. A `quoteId` is issued once and never reused, so recording a different quote
 * under an id already held is refused.
 */
export function putQuote<S extends FdTransactionState>(state: S, record: QuoteRecord): S {
  const held = state.quotes[record.quoteId];
  if (held && !jsonEqual(held.quote, record.quote)) {
    throw new StateError(`quote ${record.quoteId} is already held with different content; a quoteId is never reused`);
  }
  return { ...state, quotes: { ...state.quotes, [record.quoteId]: structuredClone(record) } };
}

// ── applications ────────────────────────────────────────────────────────────

export function putApplication<S extends FdTransactionState>(state: S, record: ApplicationRecord): S {
  return { ...state, applications: { ...state.applications, [record.applicationId]: structuredClone(record) } };
}

/** Applies `update` to a held application. Throws when the application is not held. */
export function updateApplication<S extends FdTransactionState>(
  state: S,
  applicationId: string,
  update: (application: ApplicationRecord) => ApplicationRecord,
): S {
  const held = state.applications[applicationId];
  if (!held) throw new StateError(`application ${applicationId} is not held`);
  const next = update(structuredClone(held));
  if (next.applicationId !== applicationId) throw new StateError("an update cannot change applicationId");
  return putApplication(state, next);
}

export interface EstablishedConflict {
  fieldPath: string;
  established: JsonValue;
  supplied: JsonValue;
}

/**
 * The supplied values that contradict an established field (FD-IDN-06), or `[]`. Re-sending
 * an established field with the same value is not a conflict; a field not yet established
 * never conflicts.
 */
export function establishedConflicts(application: ApplicationRecord, supplied: Record<string, JsonValue>): EstablishedConflict[] {
  const conflicts: EstablishedConflict[] = [];
  for (const [fieldPath, value] of Object.entries(supplied)) {
    if (!Object.prototype.hasOwnProperty.call(application.established, fieldPath)) continue;
    const established = application.established[fieldPath] as JsonValue;
    if (!jsonEqual(established, value)) conflicts.push({ fieldPath, established, supplied: value });
  }
  return conflicts;
}

/**
 * Records fields as established on an application. A field already established with a
 * different value is refused unless `replace` is set — which only the defined change path
 * may do (a re-quote, or a correction the issuer asked for).
 */
export function establishFields<S extends FdTransactionState>(
  state: S,
  applicationId: string,
  fields: Record<string, JsonValue>,
  opts: { replace?: boolean } = {},
): S {
  return updateApplication(state, applicationId, (application) => {
    const conflicts = opts.replace ? [] : establishedConflicts(application, fields);
    if (conflicts.length > 0) {
      throw new StateError(`would overwrite established field(s) ${conflicts.map((c) => c.fieldPath).join(", ")}`);
    }
    return { ...application, established: { ...application.established, ...structuredClone(fields) } };
  });
}

// ── deposits, servicing requests, grievances ────────────────────────────────

export function putDeposit<S extends FdTransactionState>(state: S, record: DepositRecord): S {
  return { ...state, deposits: { ...state.deposits, [record.depositId]: structuredClone(record) } };
}

/**
 * Appends a lifecycle event to a held deposit. The same event delivered again is a no-op;
 * a different event under an `eventId` already held is refused.
 */
export function appendDepositEvent<S extends FdTransactionState>(state: S, depositId: string, event: DepositEventRecord): S {
  const deposit = state.deposits[depositId];
  if (!deposit) throw new StateError(`deposit ${depositId} is not held`);
  const held = deposit.events.find((e) => e.eventId === event.eventId);
  if (held) {
    if (held.eventType !== event.eventType || held.eventDate !== event.eventDate) {
      throw new StateError(`event ${event.eventId} is already held with different content`);
    }
    return state;
  }
  return putDeposit(state, { ...deposit, events: [...deposit.events, structuredClone(event)] });
}

export function putServicingRequest<S extends FdTransactionState>(state: S, record: ServicingRequestRecord): S {
  return { ...state, servicingRequests: { ...state.servicingRequests, [record.servicingRequestId]: structuredClone(record) } };
}

export function putGrievance<S extends FdTransactionState>(state: S, record: GrievanceRecord): S {
  return { ...state, grievances: { ...state.grievances, [record.grievanceId]: structuredClone(record) } };
}

// ── idempotency replay ──────────────────────────────────────────────────────

/** The replay-store key for a scope: sender, recipient, action and `message_id`. */
export function replayKey(scope: ReplayScope): string {
  return [scope.senderId, scope.recipientId, scope.action, scope.messageId].map((s) => encodeURIComponent(s)).join("|");
}

/** The original response stored for a scope, or undefined when the message is new. */
export function lookupReplay(state: FdTransactionState, scope: ReplayScope): ReplayEntry | undefined {
  return state.replay[replayKey(scope)];
}

/**
 * Stores the response to a message. The first response stored for a scope is the one that is
 * replayed: recording again for the same scope leaves the state unchanged.
 */
export function recordReplay<S extends FdTransactionState>(state: S, entry: ReplayEntry): S {
  if (!isJsonValue(entry.response)) throw new StateError("a replayed response must be plain JSON");
  const key = replayKey(entry);
  if (state.replay[key]) return state;
  return { ...state, replay: { ...state.replay, [key]: structuredClone(entry) } };
}
