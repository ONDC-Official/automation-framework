import type { InboundMessage, InboundOutcome, JsonObject, OutboundPlan } from "@ondc-fd/fd-edge";
import type { IssuerOptions, Script } from "./bank/support.ts";
import { Applications } from "./bank/applications.ts";
import { Deposits } from "./bank/deposits.ts";
import { Holdings } from "./bank/holdings.ts";
import { IndexDesk } from "./bank/index-desk.ts";
import type { BankModules } from "./bank/modules.ts";
import { Pricing } from "./bank/pricing.ts";
import { Push } from "./bank/push.ts";
import { BankState } from "./bank/state.ts";
export { ISSUER_NAME, loadRateCard, RATE_CARD_PATH, withdrawalTermsOf } from "./bank/support.ts";
export type { Err as IssuerError, IssuerOptions, Script } from "./bank/support.ts";

/*
 * The playground issuer, computed. Quotes are priced from its rate card and the scheme, by the
 * engine; applications are tracked with the spec's state rules; deposits accrue and withdraw by
 * the normative computation. Where the spec leaves an issuer's own choice open, the choice is
 * named here as playground behaviour (P-n), so nobody mistakes it for the spec:
 *
 *   P-1 The value date is the day after the quote, as in the worked journey (quote 17 September,
 *       value date 18 September); the deposit is booked on the quote's value date, so the
 *       quoted maturity amount is the booked one.
 *   P-2 A quote is valid for 45 minutes, as in QuoteResponse (the spec's minimum is 30).
 *   P-3 The Quote's optional taxProjection is left out: its threshold is tax law, not protocol.
 *   P-4 Payment is realised 1 second after an accepted payment_instruct, and the deposit is
 *       booked straight after: on_payment_status (REALISED), then on_deposit_booked.
 *   P-5 Quote.signature is Ed25519 over the 64 digest bytes that termsDigest.value encodes
 *       ("the raw bytes of termsDigest.value"), with the issuer's signing key.
 *   P-6 The issuer answers only for what it holds. An action naming an application, quote,
 *       deposit, consent, servicing request, grievance, document, scheme, rate card or
 *       participant it does not hold is refused with FD-PROTOCOL-9111 UNKNOWN_OBJECT (the spec
 *       has no not-found code). Nothing is invented for an unknown id. The worked deposit also
 *       holds the spec's own interest certificate (document_read example) and accrual event
 *       (on_lifecycle_event example), each shown only once business time reaches its issuedAt
 *       or emittedAt.
 *   P-7 A preview is valid for 30 minutes.
 *   P-8 An application and its deposit are held by the investor app that signed the
 *       application_create; a read or action on them signed by anyone else is refused with
 *       FD-PARTICIPANT-9102. The worked journey's pre-loaded deposit has no holder, so any
 *       investor app may read and preview it. The same holds for every object the issuer keeps:
 *       quotes (held by who asked), consents, servicing requests and grievances.
 *   P-9 application_resume names the next action by state: QUOTED → eligibility_check where the
 *       scheme declares etbCheckSupported and none was made, else party_submit; PARTY_PENDING →
 *       party_submit; CONSENT_PENDING → consent_grant; KYC_PENDING → kyc_initiate; KYC_COMPLETE →
 *       application_confirm; FUNDING_PENDING → payment_instruct; BOOKED → deposit_read; anything
 *       else → application_read. Once the quote has expired (and the application is not
 *       terminal) it is quote_request, with a RE_QUOTE entry in actionRequired, as the spec says.
 *       The resume token is the application's own (resumeToken); a wrong one is FD-PROTOCOL-9111.
 *   P-10 KYC standing and the existing-customer check rest on the issuer's own records: a PAN is
 *       known (HELD, ETB_CONFIRMED) when it is the worked journey's holder's, or a party's on an
 *       application this issuer booked; otherwise NOT_HELD / NTB_CONFIRMED.
 *   P-11 The index lists only this issuer's own scheme and rate card: no other issuer is invented.
 *       indexAsOf is the time of the query, the index being live.
 *   P-12 A servicing request is acknowledged and held; executing it is not implemented yet. A
 *       second withdrawal on a deposit while one is in flight is refused (FD-SERVICING-0004).
 *   P-13 A quote_request whose previousQuoteId is an application's current quote re-binds that
 *       application to the new quote (quoteId, quoteDigest, depositTerms), as the spec's UC-04
 *       says: the application keeps its id, parties, consents and KYC; a QUOTE_EXPIRED
 *       application returns to the state it had before the quote expired. The version does not
 *       move: the quote_request answer carries only the quote, so the investor app could not
 *       learn a new version, and the spec has it continue without a re-read (to raise with the
 *       working group).
 *   P-14 Scripted transactions (FD on the Beckn workbench, `script()`): the issuer-initiated
 *       steps a flow names are sent when the flow reaches them (`push()`), not on their own.
 *       kyc_initiate then leaves the application KYC_PENDING until on_kyc_status; a payment is
 *       realised by on_payment_status and booked by on_deposit_booked; after funding, the VKYC
 *       stage is VERIFICATION_PENDING with a COMPLETE_VKYC action whose window is 30 seconds;
 *       a lapse or a cancellation after funding is REFUND_PENDING with a refund to the source
 *       account (INITIATED, then COMPLETED and the application REFUNDED). Unscripted
 *       transactions behave as before (P-4).
 *   P-15 More issuer-initiated steps for scripted transactions: on_lifecycle_event is an
 *       INTEREST_ACCRUED event on the booked deposit, computed to today (its value date if today
 *       is earlier) and kept with the deposit's events; on_grievance_status works the latest
 *       grievance on the application or its deposit one state per update (ACKNOWLEDGED →
 *       IN_PROGRESS → RESOLVED, NO_ACTION_REQUIRED); on_sla_escalation is sent once the
 *       application's slaDeadline has passed, for the state it is in and its obliged party.
 */
/**
 * The playground bank, as one object: a facade over its modules in ./bank/, one concern each.
 *
 *   state.ts         what the bank holds, its snapshot and restore, shared helpers
 *   pricing.ts       quotes (P-1, P-2, P-5)
 *   applications.ts  the application lifecycle, payment, booking, refunds (P-4, P-13, P-14)
 *   push.ts          issuer-initiated webhooks a flow names (P-14, P-15)
 *   deposits.ts      deposit reads, accrual, withdrawal previews (P-7)
 *   holdings.ts      consents, resume, KYC, payments, portfolio, documents, servicing, grievances
 *   index-desk.ts    the index: scheme, rate card, capability profile, discovery (P-11)
 *
 * `handle` answers every message by the action → handler table below; adding an action is one
 * line there and a method in its module. The other public methods are those the workbench uses.
 */
export class IssuerModel {
  private readonly s: BankState;
  private readonly m: BankModules;
  /** The issuer's operations, by action. A version-guarded action not listed goes to `guarded`. */
  private readonly handlers: Record<string, (msg: InboundMessage) => InboundOutcome | undefined>;

  constructor(opts: IssuerOptions) {
    this.s = new BankState(opts);
    const m = {} as BankModules;
    m.pricing = new Pricing(this.s, m);
    m.applications = new Applications(this.s, m);
    m.push = new Push(this.s, m);
    m.deposits = new Deposits(this.s, m);
    m.holdings = new Holdings(this.s, m);
    m.index = new IndexDesk(this.s, m);
    this.m = m;
    const { pricing, applications, deposits, holdings } = m;
    this.handlers = {
      quote_request: (x) => pricing.quote(x),
      quote_read: (x) => holdings.quoteRead(x),
      consent_grant: (x) => holdings.consentGrant(x),
      consent_withdraw: (x) => holdings.consentWithdraw(x),
      application_create: (x) => applications.create(x),
      application_read: (x) => applications.read(x),
      application_resume: (x) => holdings.resume(x),
      kyc_status_read: (x) => holdings.kycStatus(x),
      payment_read: (x) => holdings.paymentRead(x),
      portfolio_query: (x) => holdings.portfolio(x),
      deposit_read: (x) => deposits.depositRead(x),
      deposit_accrual_read: (x) => deposits.accrual(x),
      deposit_events_read: (x) => holdings.events(x),
      servicing_request_create: (x) => holdings.servicingCreate(x),
      servicing_request_read: (x) => holdings.servicingRead(x),
      servicing_request_preview: (x) => deposits.preview(x),
      document_list: (x) => holdings.documentList(x),
      document_read: (x) => holdings.documentRead(x),
      grievance_raise: (x) => holdings.grievanceRaise(x),
      grievance_read: (x) => holdings.grievanceRead(x),
      grievance_update: (x) => holdings.grievanceUpdate(x),
    };
  }

  /**
   * The issuer's answer to every operation it receives. Never undefined: an operation on an object
   * the issuer does not hold is refused (P-6), so nothing falls through to an invented answer.
   */
  handle(msg: InboundMessage): InboundOutcome {
    const out = msg.receiver.role === "INDEX" ? this.m.index.index(msg) : (this.handlers[msg.route.action] ?? (msg.route.versionGuard ? (x: InboundMessage) => this.m.applications.guarded(x) : undefined))?.(msg);
    if (!out) throw new Error(`the issuer model has no answer for ${msg.route.action}`);
    return out;
  }

  // ── what the workbench and tests use besides handle ──

  get scheme(): JsonObject {
    return this.s.scheme;
  }
  get rateCard(): JsonObject {
    return this.s.rateCard;
  }
  get workedPan(): string | undefined {
    return this.s.workedPan;
  }
  snapshot(): JsonObject {
    return this.s.snapshot();
  }
  restore(snapshot: JsonObject): void {
    this.s.restore(snapshot);
  }
  quote(msg: InboundMessage): InboundOutcome {
    return this.m.pricing.quote(msg);
  }
  create(msg: InboundMessage): InboundOutcome {
    return this.m.applications.create(msg);
  }
  read(msg: InboundMessage): InboundOutcome | undefined {
    return this.m.applications.read(msg);
  }
  accrual(msg: InboundMessage): InboundOutcome | undefined {
    return this.m.deposits.accrual(msg);
  }
  preview(msg: InboundMessage): InboundOutcome | undefined {
    return this.m.deposits.preview(msg);
  }
  participant(): JsonObject {
    return this.m.index.participant();
  }
  /** How a website flow's transaction is run (P-14). */
  script(transactionId: string, script: Script = {}): void {
    this.m.applications.script(transactionId, script);
  }
  applicationIn(transactionId: string): string | undefined {
    return this.m.applications.applicationIn(transactionId);
  }
  expireQuote(applicationId: string): void {
    this.m.applications.expireQuote(applicationId);
  }
  push(applicationId: string, action: string): { plans: OutboundPlan[] } | { waitMs: number } {
    return this.m.push.push(applicationId, action);
  }
}
