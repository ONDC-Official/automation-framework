/**
 * The engine's public types (M2-DESIGN §7): the configuration, the inbound message `observe`
 * judges, the draft request and result, the record `sent` takes, and the engine itself.
 */
import type { SignedBytes } from "../digest.js";
import type { BusinessCalendar } from "../sla.js";
import type { FdFixtures } from "../fixtures/index.js";
import type { RouteIndex } from "../routes.js";
import type { SpecDocument } from "../spec.js";
import type { FdTransactionState, Finding } from "../state.js";
import type { FdScenario } from "./scenario.js";
import type { EngineRole, Endpoint, FdState, Verdict } from "./state.js";

/** A message body as JSON. Bodies are navigated freely, so they are typed loosely. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- arbitrary FD JSON bodies
export type Json = any;

/** The workbench's own identity in the role it plays. */
export interface FdIdentity {
  /** ONDC Registry `subscriber_id`: `bap_id` as investor app, `bpp_id` as issuer or index. */
  subscriberId: string;
  /** Protocol base URI: `bap_uri` as investor app (callbacks), `bpp_uri` as issuer or index. */
  subscriberUri: string;
  /** Ed25519 private key, base64: a 32-byte seed or a 64-byte libsodium secret key. The issuer signs quotes with it. */
  signingPrivateKey?: string;
  /** The Registry `unique_key_id` of that key; the quote's `signatureKeyId` is `<subscriberId>|<uniqueKeyId>|ed25519`. */
  uniqueKeyId?: string;
}

export interface EngineConfig {
  /** The FD OpenAPI document: YAML/JSON text or a parsed object. */
  spec: string | SpecDocument;
  /**
   * The route table: build.yaml (its `x-fd-routes`), the table object, `fd_routes.yaml` text, or a
   * loaded `RouteIndex`. Omitted: derived from `spec`. Its version must be the spec's release.
   */
  routes?: unknown;
  identity: FdIdentity;
  /** The role the **workbench** plays; the participant under test plays the counterpart. */
  role: EngineRole;
  /** Default: `() => new Date()`. Every timestamp and every expiry check reads it. */
  clock?: () => Date;
  /** Default: `defaultFixtures()`. */
  fixtures?: FdFixtures;
  /**
   * Resolves an Ed25519 public key (base64, 32 bytes) from the Registry: `subscriberId` and the
   * key's `unique_key_id`. The investor-app role needs it to verify quote signatures; without it
   * every quote signature is a finding (the judge fails closed).
   */
  keyLookup?: (subscriberId: string, uniqueKeyId: string) => Promise<string>;
  /** Investor-app role: the participant under test, when a draft request does not name it. */
  counterparty?: Endpoint;
  /** Default: `crypto.randomUUID`. Message ids and minted identifiers come from it. */
  uuid?: () => string;
  /** `context.ttl` on drafted messages. Default `PT30S`. */
  ttl?: string;
  /** What a quote signature is over (README, open questions). Default `digest`: the 64 decoded bytes. */
  quoteSignedBytes?: SignedBytes;
  /**
   * The business calendar "T+N business days" obligations are counted in: a refund's
   * `slaDeadline`, the refund-initiation SLA of a cancellation. Default: Monday to Friday in IST,
   * no holidays (`weekdayCalendar()`), which a holiday can make stricter than the issuer's own.
   */
  businessCalendar?: BusinessCalendar;
}

/** A message the participant under test sent, as the playground received it. */
export interface Inbound {
  /**
   * The body. For a GET read, fd-gate's internal frame
   * (`{context, fdEnvelope, message: {pathParams, query}}`), since the participant sent none.
   */
  body: Json;
  action: string;
  /** `GET` or `POST`. Default: the route's method. */
  method?: string;
  pathParams?: Record<string, string>;
  query?: Record<string, string>;
  /** The HTTP status a response travelled with (a SYNC answer or an acknowledgement). */
  httpStatus?: number;
  receivedAt?: string;
  /**
   * Investor-app role: the `message_id` of the workbench request this SYNC answer is for.
   * Default: the answer's echoed `context.message_id` for a POST, else the latest open request
   * of that action.
   */
  requestMessageId?: string;
  /**
   * Issuer and index roles: the scenario of the step that answers this request (D-4). It is
   * applied when the request is decided, so a refusal it forces (`expectError`) never changes
   * the record the way an acceptance would. `FD-PRODUCT-0007` on a quote-bound request treats
   * the quote as expired: the application moves to `QUOTE_EXPIRED`. Other roles ignore it.
   */
  scenario?: FdScenario;
}

export interface ObserveResult {
  state: FdState;
  /** This message's findings. They are also appended to `state.engine.findings`. */
  findings: Finding[];
  /** Set when the message repeats one already observed (same message id, same body): its `message_id`. */
  replayOf?: string;
  /** Issuer and index roles: the verdict on a request, which the callback or SYNC answer follows. */
  verdict?: Verdict;
}

export interface DraftRequest {
  action: string;
  /** The request a callback or SYNC answer answers: the `Inbound` given to `observe`. */
  answering?: Inbound;
  scenario?: FdScenario;
  /** Step inputs: overrides of what the engine would draft from state and fixtures. README lists every key. */
  userInputs?: Record<string, unknown>;
  /** Investor-app role: the participant under test, kept in state after first use. */
  counterparty?: Endpoint;
}

export interface DraftResult {
  state: FdState;
  /** The complete message. For a GET request (investor-app role), the internal frame fd-gate strips. */
  body: Json;
  /** The route's path parameters, for `X-Pwb-Fd-Path-Params`. */
  pathParams: Record<string, string>;
  /** SYNC answers only: 200, for a result and for a NACK alike. */
  httpStatus?: number;
  /** The drafted message's `context.message_id`. */
  messageId: string | null;
}

/** What the workbench actually sent, after the step script's tweaks. */
export interface SentMessage {
  action: string;
  body: Json;
  pathParams?: Record<string, string>;
  /** For a callback or SYNC answer: the `message_id` of the request it answers. */
  answering?: string;
  httpStatus?: number;
  /** A re-send of a stored message (`/fd/replay`, or a scenario retry). Also detected on its own. */
  replay?: boolean;
  /** Investor-app role: the refusal the participant must answer this request with. */
  expectError?: string;
}

export interface StoredMessage {
  action: string;
  body: Json;
  pathParams: Record<string, string>;
}

/** A session state: an `FdState`, or a v0 `FdTransactionState` (the engine adds its ledger). */
export type SessionState = FdState | FdTransactionState;

export interface FdEngine {
  readonly role: EngineRole;
  readonly routes: RouteIndex;
  readonly fixtures: FdFixtures;
  /** A fresh session state for a transaction. A null id is minted on the first draft. */
  initialState(transactionId?: string | null): FdState;
  /**
   * A message from the participant under test: a request, a callback, a webhook, or the SYNC
   * answer to a workbench request. Judged against the state; the state advances when the
   * message is accepted.
   */
  observe(state: SessionState, inbound: Inbound): Promise<ObserveResult>;
  /** Drafts the workbench's next message: complete and valid; the step script may then tweak it. */
  draft(state: SessionState, request: DraftRequest): Promise<DraftResult>;
  /** Records what the workbench actually sent: the ledger, the replay store and the state it implies. */
  sent(state: SessionState, message: SentMessage): FdState;
  /** The callback (or SYNC answer) sent for a request, for re-sending on a replay (§6). */
  replayFor(state: SessionState, requestMessageId: string): StoredMessage | undefined;
  serialise(state: SessionState): string;
  deserialise(text: string): FdState;
}
