import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Identity, InboundMessage, InboundOutcome, Json, JsonObject, OutboundPlan } from "@ondc-fd/fd-edge";
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import type { Basis, CivilDate, CompoundingFrequency, DayCountConvention, PayoutFrequency, RoundingRule, TenureUnit, WithdrawalTerms } from "@ondc-fd/fd-engine";
import {
  accrue,
  addDays,
  addTenure,
  checkFull,
  checkPartial,
  daysBetween,
  effectiveYield,
  formatDate,
  interestPaidBy,
  parseDate,
  Ratio,
  remainder,
  selectBand,
  termsDigest,
  withdrawalFigures,
} from "@ondc-fd/fd-engine";
import type { Templates } from "@ondc-fd/fd-templates";
import { istTimestamp, signBytes } from "@ondc-fd/fd-wire";
import { personalize } from "./personalize.ts";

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

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
/** A deep copy, typed as the JSON it is (fields copied out of parsed bodies are JSON). */
const clone = <T = Json>(v: unknown): T => structuredClone(v) as T;
const money = (r: Ratio): JsonObject => ({ amount: r.toFixed(2), currency: "INR", minorUnits: 2 });
const amountOf = (m: unknown): Ratio => Ratio.decimal(String((m as JsonObject)["amount"]));
const rateOf = (r: unknown): Ratio => Ratio.percent(String((r as JsonObject)["value"]));
const rateJson = (fraction: Ratio): JsonObject => ({ value: fraction.mul(Ratio.of(100)).round("HALF_UP_TO_PAISA").toFixed(2), basis: "PER_ANNUM" });
const tenureOf = (t: unknown) => ({ duration: Number((t as JsonObject)["duration"]), unit: String((t as JsonObject)["unit"]) as TenureUnit });
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const stagesOtherThan = (a: JsonObject, stage: string): JsonObject[] => (Array.isArray(a["stageStatus"]) ? (a["stageStatus"] as JsonObject[]).filter((x) => x["stage"] !== stage) : []);
const firstParty = (a: JsonObject): string => String((Array.isArray(a["parties"]) ? (a["parties"] as JsonObject[])[0]?.["partyId"] : undefined) ?? "PTY-1");
/** The VKYC window after funding, for scripted transactions (P-14). */
const VKYC_WINDOW_MS = 30_000;
/** `n` business days (Monday to Friday) after `from`, at the same time of day. */
function addBusinessDays(from: Date, n: number): Date {
  const d = new Date(from.getTime());
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) left--;
  }
  return d;
}

export const RATE_CARD_PATH = new URL("../fixtures/rate-card.source.json", import.meta.url);

interface Bucket {
  tenureFrom: { duration: number; unit: TenureUnit };
  tenureTo: { duration: number; unit: TenureUnit };
  amountSlabFrom: JsonObject;
  amountSlabTo: JsonObject;
  customerCategory: string;
  payoutFrequency: string;
  interestRate: JsonObject;
  effectiveYield: JsonObject;
  compounding: JsonObject;
}

/** Loads the rate card and computes every bucket's effectiveYield (mandatory on every bucket). */
export function loadRateCard(): JsonObject {
  const { card } = JSON.parse(readFileSync(RATE_CARD_PATH, "utf8")) as { card: JsonObject };
  for (const b of card["buckets"] as unknown as Bucket[]) {
    const c = b.compounding;
    b.effectiveYield = { value: effectiveYield(rateOf(b.interestRate), c["frequency"] as CompoundingFrequency, b.payoutFrequency as PayoutFrequency).toFixed(2), basis: "PER_ANNUM" };
  }
  return card;
}

interface AppRecord {
  application: JsonObject;
  /** The investor app that signed application_create (P-8). */
  holder: string;
  quote: JsonObject;
  investor: { subscriberId: string; uri: string };
  transactionId: string;
  parties: Map<string, JsonObject>;
  nomination?: JsonObject;
  noNomineeDeclaration?: JsonObject;
  paymentInstruction?: JsonObject;
  /** Refunds raised against the application (payment_read returns them all). */
  refunds: JsonObject[];
  /** The state the application had when its quote expired (P-13). */
  stateBeforeExpiry?: string;
}

/** How a scripted transaction's issuer-initiated steps are sent (P-14). */
export interface Script {
  /** Hold kyc_initiate's callback this long, so on_kyc_status can overtake it (scenario 38). */
  holdKycCallbackMs?: number;
}

interface DepositRecord {
  deposit: JsonObject;
  /** The investor app that holds it; absent for the pre-loaded worked deposit (P-8). */
  holder?: string;
  /** The holder's PANs, for portfolio_query and KYC standing (P-10). */
  pans: string[];
  /** Documents the issuer holds for this deposit. */
  documents: JsonObject[];
  /** Lifecycle events emitted on it. */
  events: JsonObject[];
  category: string;
  partialWithdrawals: number;
}

export interface IssuerOptions {
  templates: Templates;
  codes: ErrorCodes;
  identity: Identity;
  now?: () => Date;
  /** Delay before payment realisation and booking (P-4). */
  realisationDelayMs?: number;
  callbackDelayMs?: number;
  /** The VKYC window after funding for scripted transactions (P-14); default 30 seconds. */
  vkycWindowMs?: number;
}

type Err = { code: string; message: string; fieldPath?: string; reference?: string };

export class IssuerModel {
  private readonly opts: IssuerOptions;
  readonly scheme: JsonObject;
  readonly rateCard: JsonObject;
  private readonly quotes = new Map<string, { quote: JsonObject; valueDate: CivilDate; holder: string }>();
  private readonly consents = new Map<string, { consent: JsonObject; holder: string }>();
  private readonly servicing = new Map<string, { request: JsonObject; holder?: string; depositId: string }>();
  private readonly grievances = new Map<string, { grievance: JsonObject; holder: string }>();
  /** The worked journey holder's PAN (QuoteRequest/ReadDepositResponse journey): known to this issuer (P-10). */
  private readonly knownPans = new Set<string>();
  /** The worked journey holder's PAN, which this issuer holds a relationship for (P-10). */
  readonly workedPan: string | undefined;
  private readonly apps = new Map<string, AppRecord>();
  private readonly deposits = new Map<string, DepositRecord>();
  private readonly previews = new Map<string, JsonObject>();
  /** transaction_id → its script (P-14). */
  private readonly scripts = new Map<string, Script>();

  constructor(opts: IssuerOptions) {
    this.opts = opts;
    const t = opts.templates.templates;
    // The spec's ReadSchemeResponse scheme, offered by this issuer.
    this.scheme = clone<JsonObject>(((t["discovery_scheme_read"]!.response!.body as JsonObject)["message"] as JsonObject)["scheme"]);
    this.scheme["issuerSubscriberId"] = opts.identity.subscriberId;
    this.rateCard = loadRateCard();
    this.rateCard["issuerSubscriberId"] = opts.identity.subscriberId;
    // The worked journey's deposit, as the spec's ReadDepositResponse holds it.
    const seeded = clone<JsonObject>(((t["deposit_read"]!.response!.body as JsonObject)["message"] as JsonObject)["deposit"] as JsonObject);
    const seededDocs = (((t["document_list"]?.response?.body as JsonObject | undefined)?.["message"] as JsonObject | undefined)?.["documents"] as JsonObject[] | undefined) ?? [];
    const seededEvents = (((t["deposit_events_read"]?.response?.body as JsonObject | undefined)?.["message"] as JsonObject | undefined)?.["events"] as JsonObject[] | undefined) ?? [];
    // The spec's document_read and on_lifecycle_event examples are this deposit's interest certificate and
    // an accrual event; it holds them too (shown only once the business clock reaches them, P-6).
    const depositId = String(seeded["depositId"]);
    const exampleDoc = ((t["document_read"]?.response?.body as JsonObject | undefined)?.["message"] as JsonObject | undefined)?.["document"] as JsonObject | undefined;
    if (exampleDoc && `${String(exampleDoc["name"])} ${String(exampleDoc["url"])}`.includes(depositId.replace(/^FD-EXBANK-0+/, "")) && !seededDocs.some((d) => d["documentId"] === exampleDoc["documentId"])) seededDocs.push(exampleDoc);
    const exampleEvent = ((t["on_lifecycle_event"]?.request?.body as JsonObject | undefined)?.["message"] as JsonObject | undefined)?.["event"] as JsonObject | undefined;
    if (exampleEvent && exampleEvent["depositId"] === depositId && !seededEvents.some((e) => e["eventId"] === exampleEvent["eventId"])) seededEvents.push(exampleEvent);
    const workedPan = workedJourneyPan(t);
    if (workedPan) this.knownPans.add(workedPan);
    this.workedPan = workedPan;
    this.deposits.set(String(seeded["depositId"]), { deposit: seeded, category: "SENIOR_CITIZEN", partialWithdrawals: 0, pans: workedPan ? [workedPan] : [], documents: clone(seededDocs), events: clone(seededEvents) });
  }

  private now(): Date {
    return this.opts.now ? this.opts.now() : new Date();
  }

  // ── what the issuer holds, kept across a restart ───────────────────────────────────────────

  /**
   * Everything the issuer holds, as plain JSON (format 1): written to the workbench's store after a
   * change and read back at start, so a flow, or a deposit read weeks after booking, survives a
   * restart. The worked deposit seeded at construction is part of it.
   */
  snapshot(): JsonObject {
    const entries = <V>(m: Map<string, V>, f: (v: V) => unknown = (v) => v) => [...m].map(([k, v]) => [k, f(v)]);
    return clone({
      format: 1,
      quotes: entries(this.quotes),
      consents: entries(this.consents),
      servicing: entries(this.servicing),
      grievances: entries(this.grievances),
      knownPans: [...this.knownPans],
      apps: entries(this.apps, (r) => ({ ...r, parties: [...r.parties] })),
      deposits: entries(this.deposits),
      previews: entries(this.previews),
      scripts: entries(this.scripts),
    });
  }

  /** Restores what `snapshot()` wrote (replacing what is held). Refuses a format it does not know. */
  restore(snapshot: JsonObject): void {
    if (snapshot["format"] !== 1) throw new Error(`issuer state format ${String(snapshot["format"])} is not one this workbench reads`);
    const fill = <V>(m: Map<string, V>, list: unknown, f: (v: any) => V = (v) => v as V) => {
      m.clear();
      for (const [k, v] of (list as [string, unknown][] | undefined) ?? []) m.set(k, f(clone(v)));
    };
    fill(this.quotes, snapshot["quotes"]);
    fill(this.consents, snapshot["consents"]);
    fill(this.servicing, snapshot["servicing"]);
    fill(this.grievances, snapshot["grievances"]);
    this.knownPans.clear();
    for (const p of (snapshot["knownPans"] as string[] | undefined) ?? []) this.knownPans.add(p);
    fill(this.apps, snapshot["apps"], (r) => ({ ...r, parties: new Map(r.parties as [string, JsonObject][]) }) as AppRecord);
    fill(this.deposits, snapshot["deposits"]);
    fill(this.previews, snapshot["previews"]);
    fill(this.scripts, snapshot["scripts"]);
  }

  /** Today in IST, as a calendar date. */
  private today(): CivilDate {
    return parseDate(istTimestamp(this.now()).slice(0, 10));
  }

  private error(e: Err): JsonObject {
    const c = this.opts.codes.get(e.code);
    if (!c) throw new Error(`uncatalogued code ${e.code}`);
    return {
      code: c.code,
      class: c.class,
      ...(c.reason ? { reason: c.reason } : {}),
      message: e.message,
      obligedParty: "N-01 INVESTOR_APP",
      retryable: c.retryable,
      ...(c.retryable ? { retryAfter: "PT30S" } : {}),
      ...(e.reference ? { reference: e.reference } : {}),
      ...(e.fieldPath ? { fieldPath: e.fieldPath } : {}),
    };
  }

  /** P-8: refuses a caller that does not hold the object the path names. */
  private notHolder(msg: InboundMessage, holder: string | undefined, what: string): InboundOutcome | undefined {
    if (holder === undefined || msg.signer.subscriberId === holder) return undefined;
    return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `${what} is not held through ${msg.signer.subscriberId}` };
  }

  // ── pricing ────────────────────────────────────────────────────────────────────────────

  private schemeBasis(principal: Ratio, rate: Ratio, valueDate: CivilDate, payout: PayoutFrequency): Basis {
    const c = this.scheme["compounding"] as JsonObject;
    return {
      principal,
      rate,
      valueDate,
      frequency: c["frequency"] as CompoundingFrequency,
      dayCount: c["dayCountConvention"] as DayCountConvention,
      rounding: c["roundingRule"] as RoundingRule,
      payout,
    };
  }

  /** The rate card's rate (fraction) for this category, payout, amount and a run of `days` from `valueDate`. */
  cardRate(category: string, payout: string, amount: Ratio, valueDate: CivilDate, days: number): Ratio | undefined {
    for (const b of this.rateCard["buckets"] as unknown as Bucket[]) {
      if (b.customerCategory !== category || b.payoutFrequency !== payout) continue;
      if (amount.cmp(amountOf(b.amountSlabFrom)) < 0 || amount.cmp(amountOf(b.amountSlabTo)) > 0) continue;
      const lo = daysBetween(valueDate, addTenure(valueDate, b.tenureFrom.duration, b.tenureFrom.unit));
      const hi = daysBetween(valueDate, addTenure(valueDate, b.tenureTo.duration, b.tenureTo.unit));
      if (days >= lo && days <= hi) return rateOf(b.interestRate);
    }
    return undefined;
  }

  /** quote_request (SYNC): a binding quote, priced and digested by the engine, signed. */
  quote(msg: InboundMessage): InboundOutcome {
    const m = msg.body!["message"] as JsonObject;
    const terms = m["depositTerms"] as JsonObject;
    if (m["schemeId"] !== this.scheme["schemeId"]) {
      return { kind: "nack", code: "FD-PRODUCT-9003", message: `this issuer offers ${String(this.scheme["schemeId"])}, not ${String(m["schemeId"])}`, fieldPath: "/message/schemeId" };
    }
    const principal = amountOf(terms["principal"]);
    const bounds = this.scheme["amountBounds"] as JsonObject;
    const min = amountOf(bounds["min"]);
    const max = bounds["max"] ? amountOf(bounds["max"]) : undefined;
    const multiples = bounds["multiples"] ? amountOf(bounds["multiples"]) : undefined;
    if (principal.cmp(min) < 0 || (max && principal.cmp(max) > 0) || (multiples && principal.div(multiples).den !== 1n)) {
      return { kind: "nack", code: "FD-PRODUCT-9001", message: `the principal is outside the scheme's bounds (min ${min.toFixed(2)}${max ? `, max ${max.toFixed(2)}` : ""}${multiples ? `, in multiples of ${multiples.toFixed(2)}` : ""})`, fieldPath: "/message/depositTerms/principal/amount" };
    }
    const tenure = tenureOf(terms["tenure"]);
    if (!(this.scheme["tenureOptions"] as JsonObject[]).some((t) => sameJson(tenureOf(t), tenure))) {
      return { kind: "nack", code: "FD-PRODUCT-9002", message: `the scheme offers no ${tenure.duration} ${tenure.unit} tenure`, fieldPath: "/message/depositTerms/tenure" };
    }
    const payout = String(terms["payoutFrequency"]) as PayoutFrequency;
    if (!(this.scheme["payoutFrequencies"] as string[]).includes(payout)) {
      return { kind: "nack", code: "FD-PRODUCT-9002", message: `the scheme does not pay ${payout}`, fieldPath: "/message/depositTerms/payoutFrequency" };
    }
    const category = typeof m["customerCategory"] === "string" ? (m["customerCategory"] as string) : "GENERAL";
    const valueDate = addDays(this.today(), 1); // P-1
    const maturity = addTenure(valueDate, tenure.duration, tenure.unit);
    const rate = this.cardRate(category, payout, principal, valueDate, daysBetween(valueDate, maturity));
    if (!rate) return { kind: "nack", code: "FD-PRODUCT-9002", message: `no rate bucket prices ${category} ${payout} for ${tenure.duration} ${tenure.unit}`, fieldPath: "/message/depositTerms/tenure" };

    const basis = this.schemeBasis(principal, rate, valueDate, payout);
    const acc = accrue(basis, maturity);
    const now = this.now();
    const quote: JsonObject = {
      quoteId: `QT-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
      issuerSubscriberId: this.opts.identity.subscriberId,
      schemeId: String(this.scheme["schemeId"]),
      rateCardId: String(this.rateCard["rateCardId"]),
      requestedAmount: money(principal),
      tenure,
      payoutFrequency: payout,
      customerCategory: category,
      interestRate: rateJson(rate),
      effectiveYield: { value: effectiveYield(rate, basis.frequency, payout).toFixed(2), basis: "PER_ANNUM" },
      projectedMaturityDate: formatDate(maturity),
      projectedMaturityAmount: money(acc.balance),
      interestScheduleProjection: payout === "CUMULATIVE" ? [] : acc.lines.map((l) => ({ dueDate: formatDate(l.end), grossInterest: money(l.interest) })),
      prematureWithdrawalTerms: clone(this.scheme["prematureWithdrawal"]),
      ...(this.scheme["partialWithdrawal"] ? { partialWithdrawalTerms: clone(this.scheme["partialWithdrawal"]) } : {}),
      validFrom: istTimestamp(now),
      validTill: istTimestamp(new Date(now.getTime() + 45 * 60_000)), // P-2
      bindingConditions: ["FUNDS_REALISED_WITHIN_VALIDITY", "CUSTOMER_CATEGORY_ELIGIBILITY_CONFIRMED", "ENTITY_CLASS_ACCEPTED"],
      ...(typeof m["previousQuoteId"] === "string" ? { previousQuoteId: m["previousQuoteId"] } : {}),
    };
    const digest = termsDigest(quote);
    quote["termsDigest"] = digest;
    quote["signature"] = signBytes(Buffer.from(digest.value, "base64"), this.opts.identity.privateKey); // P-5
    quote["signatureKeyId"] = `${this.opts.identity.subscriberId}|${this.opts.identity.uniqueKeyId}|ed25519`;
    this.quotes.set(String(quote["quoteId"]), { quote, valueDate, holder: msg.signer.subscriberId });
    if (typeof m["previousQuoteId"] === "string") this.rebind(msg, String(m["previousQuoteId"]), quote);

    const body = personalize(this.opts.templates.templates["quote_request"]!.response!.body, { ids: {}, advanceVersion: false });
    (body["message"] as JsonObject)["quote"] = quote;
    (body["fdEnvelope"] as JsonObject)["correlation"] = { quoteId: quote["quoteId"] as string };
    return { kind: "sync", body };
  }

  // ── applications ───────────────────────────────────────────────────────────────────────

  private callback(msg: InboundMessage, action: string, app: JsonObject, error?: JsonObject, extra: JsonObject = {}): OutboundPlan {
    const ctx = msg.body!["context"] as JsonObject;
    const body = personalize(this.opts.templates.templates[action]!.request!.body, { ids: { applicationId: String(app["applicationId"]) }, advanceVersion: false });
    const message = body["message"] as JsonObject;
    message["application"] = clone(app);
    for (const [k, v] of Object.entries(extra)) message[k] = v;
    if (error) message["error"] = error;
    else delete message["error"];
    const env = body["fdEnvelope"] as JsonObject;
    env["correlation"] = { applicationId: app["applicationId"] as string, quoteId: app["quoteId"] as string, applicationVersion: app["version"] as number };
    return {
      action,
      toUri: String(ctx["bap_uri"]),
      toSubscriberId: String(ctx["bap_id"]),
      body,
      inReplyTo: { messageId: String(ctx["message_id"]), transactionId: String(ctx["transaction_id"]), context: ctx },
      delayMs: this.opts.callbackDelayMs ?? 300,
    };
  }

  private advance(rec: AppRecord, change: (a: JsonObject) => void): void {
    change(rec.application);
    rec.application["version"] = (rec.application["version"] as number) + 1;
  }

  /** application_create (ASYNC). */
  create(msg: InboundMessage): InboundOutcome {
    const submitted = (msg.body!["message"] as JsonObject)["application"] as JsonObject;
    const id = String(submitted["applicationId"]);
    const quoteId = String(submitted["quoteId"]);
    const ctx = msg.body!["context"] as JsonObject;
    const existing = this.apps.get(id);
    const reject = (e: Err) => ({ kind: "async" as const, followUps: [this.callback(msg, "on_application_create", { ...clone<JsonObject>(submitted), state: "REJECTED", version: existing ? (existing.application["version"] as number) : 1 }, this.error(e))] });
    if (existing) {
      const foreign = this.notHolder(msg, existing.holder, `application ${id}`);
      if (foreign) return foreign;
      if (existing.application["quoteId"] === quoteId && sameJson(existing.application["depositTerms"], submitted["depositTerms"])) {
        return { kind: "async", followUps: [this.callback(msg, "on_application_create", existing.application)] };
      }
      return reject({ code: "FD-PROTOCOL-9001", message: `application ${id} already exists with different content`, fieldPath: "/message/application/applicationId" });
    }
    const q = this.quotes.get(quoteId);
    if (!q) return reject({ code: "FD-PRODUCT-0007", message: `quote ${quoteId} is unknown to this issuer, or has expired`, fieldPath: "/message/application/quoteId", reference: quoteId });
    if (q.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `quote ${quoteId} was not issued to ${msg.signer.subscriberId}` };
    if (this.now().getTime() > Date.parse(String(q.quote["validTill"]))) {
      return reject({ code: "FD-PRODUCT-0007", message: `quote ${quoteId} expired at ${String(q.quote["validTill"])}`, reference: quoteId });
    }
    const mismatch = this.termsMismatch(submitted["depositTerms"] as JsonObject, q.quote, "/message/application/depositTerms");
    if (mismatch) return reject(mismatch);
    const application: JsonObject = {
      ...clone<JsonObject>(submitted),
      state: "QUOTED",
      version: 1,
      obligedParty: "A-01 investor",
      slaDeadline: String(q.quote["validTill"]),
      quoteDigest: clone(q.quote["termsDigest"]),
      issuerSubscriberId: this.opts.identity.subscriberId,
      expiresAt: String(q.quote["validTill"]),
      resumeToken: `RSM-${randomUUID().replace(/-/g, "").slice(0, 16)}`,
    };
    delete application["nomination"];
    delete application["noNomineeDeclaration"];
    const rec: AppRecord = { application, holder: msg.signer.subscriberId, quote: q.quote, investor: { subscriberId: String(ctx["bap_id"]), uri: String(ctx["bap_uri"]) }, transactionId: String(ctx["transaction_id"]), parties: new Map(), refunds: [] };
    for (const p of (submitted["parties"] as JsonObject[]) ?? []) rec.parties.set(String(p["partyId"]), clone(p));
    this.apps.set(id, rec);
    return { kind: "async", followUps: [this.callback(msg, "on_application_create", application)] };
  }

  /** Deposit terms established at quote time (FD-IDN-06): principal, tenure, payout frequency. */
  private termsMismatch(terms: JsonObject, quote: JsonObject, base: string): Err | undefined {
    if (!amountOf(terms["principal"]).eq(amountOf(quote["requestedAmount"]))) {
      return { code: "FD-PROTOCOL-0012", message: `principal ${String((terms["principal"] as JsonObject)["amount"])} differs from the quote's ${String((quote["requestedAmount"] as JsonObject)["amount"])}`, fieldPath: `${base}/principal/amount` };
    }
    if (!sameJson(tenureOf(terms["tenure"]), tenureOf(quote["tenure"]))) return { code: "FD-PROTOCOL-0012", message: "tenure differs from the quote's", fieldPath: `${base}/tenure` };
    if (terms["payoutFrequency"] !== quote["payoutFrequency"]) return { code: "FD-PROTOCOL-0012", message: "payoutFrequency differs from the quote's", fieldPath: `${base}/payoutFrequency` };
    return undefined;
  }

  /**
   * Every version-guarded action, in the spec's order: (the edge has already replayed a repeated
   * message_id) → version → quote expiry → digest → terms. A stale version is rejected with
   * FD-PROTOCOL-0011 and changes nothing.
   */
  guarded(msg: InboundMessage): InboundOutcome | undefined {
    const action = msg.route.action;
    const cb = msg.route.callback!;
    const env = msg.body!["fdEnvelope"] as JsonObject;
    const corr = isObj(env["correlation"]) ? (env["correlation"] as JsonObject) : {};
    const id = msg.params["applicationId"] ?? String(corr["applicationId"] ?? "");
    const rec = this.apps.get(id);
    if (!rec) return this.unknown("application", id, msg.params["applicationId"] ? undefined : "/fdEnvelope/correlation/applicationId"); // P-6
    const foreign = this.notHolder(msg, rec.holder, `application ${id}`);
    if (foreign) return foreign;
    const app = rec.application;
    const m = msg.body!["message"] as JsonObject;
    const fail = (e: Err) => ({ kind: "async" as const, followUps: [this.callback(msg, cb, app, this.error(e))] });

    if (corr["applicationVersion"] !== app["version"]) {
      return fail({
        code: "FD-PROTOCOL-0011",
        message: `the request was decided against applicationVersion ${String(corr["applicationVersion"])}; the current version is ${String(app["version"])} (${String(app["state"])})`,
        reference: String(app["version"]),
        fieldPath: "/fdEnvelope/correlation/applicationVersion",
      });
    }
    if (["REJECTED", "CANCELLED", "BOOKED", "REFUNDED", "ABANDONED"].includes(String(app["state"]))) {
      return fail({ code: "FD-SERVICING-0011", message: `the application is ${String(app["state"])}` });
    }
    const quoteBound = action === "application_confirm" || action === "payment_instruct";
    if (quoteBound && this.now().getTime() > Date.parse(String(rec.quote["validTill"]))) {
      this.advance(rec, (a) => {
        rec.stateBeforeExpiry = String(a["state"]);
        a["state"] = "QUOTE_EXPIRED";
        a["obligedParty"] = "N-01 INVESTOR_APP";
      });
      return fail({ code: "FD-PRODUCT-0007", message: `the quote expired at ${String(rec.quote["validTill"])}`, reference: String(rec.quote["quoteId"]) });
    }
    if (quoteBound) {
      const digest = isObj(m["quoteDigest"]) ? (m["quoteDigest"] as JsonObject)["value"] : undefined;
      if (digest !== (app["quoteDigest"] as JsonObject)["value"]) {
        return fail({ code: "FD-PRODUCT-0011", message: "quoteDigest is not the digest of the application's current quote", fieldPath: "/message/quoteDigest", reference: String(app["quoteId"]) });
      }
    }

    switch (action) {
      case "application_confirm": {
        if (m["quoteId"] !== app["quoteId"]) return fail({ code: "FD-PROTOCOL-0012", message: `quoteId ${String(m["quoteId"])} is not the application's ${String(app["quoteId"])}`, fieldPath: "/message/quoteId" });
        const mismatch = this.termsMismatch(m["depositTerms"] as JsonObject, rec.quote, "/message/depositTerms");
        if (mismatch) return fail(mismatch);
        this.advance(rec, (a) => {
          a["state"] = "FUNDING_PENDING";
          a["obligedParty"] = "A-01 investor";
        });
        return { kind: "async", followUps: [this.callback(msg, cb, app)] };
      }
      case "payment_instruct": {
        const pi = clone<JsonObject>(m["paymentInstruction"] as JsonObject);
        if (!amountOf(pi["amount"]).eq(amountOf(rec.quote["requestedAmount"]))) {
          return fail({ code: "FD-PROTOCOL-0012", message: `the amount must equal the quoted principal ${String((rec.quote["requestedAmount"] as JsonObject)["amount"])} exactly`, fieldPath: "/message/paymentInstruction/amount/amount" });
        }
        pi["state"] = "PENDING";
        rec.paymentInstruction = pi;
        this.advance(rec, (a) => {
          a["paymentInstructionId"] = pi["paymentInstructionId"] as string;
        });
        // P-14: a scripted transaction's realisation and booking are the flow's own steps.
        if (this.scripts.has(rec.transactionId)) return { kind: "async", followUps: [this.callback(msg, cb, app, undefined, { paymentInstruction: clone(pi) })] };
        const plans = [this.callback(msg, cb, app, undefined, { paymentInstruction: clone(pi) }), ...this.realiseAndBook(rec)];
        return { kind: "async", followUps: plans };
      }
      case "party_submit": {
        const parties = (m["parties"] as JsonObject[]) ?? [];
        const correcting = m["isCorrection"] === true && app["state"] === "ACTION_REQUIRED";
        for (let i = 0; i < parties.length; i++) {
          const p = parties[i]!;
          const known = rec.parties.get(String(p["partyId"]));
          if (known && Array.isArray(known["identifiers"]) && Array.isArray(p["identifiers"])) {
            const ids = p["identifiers"] as JsonObject[];
            for (let j = 0; j < ids.length; j++) {
              const was = (known["identifiers"] as JsonObject[]).find((x) => x["type"] === ids[j]!["type"]);
              if (was && was["value"] !== undefined && ids[j]!["value"] !== undefined && was["value"] !== ids[j]!["value"]) {
                return fail({ code: "FD-PROTOCOL-0012", message: `${String(p["partyId"])}'s ${String(ids[j]!["type"])} was established when the party was first accepted; a different value was supplied`, fieldPath: `/message/parties/${i}/identifiers/${j}/value` });
              }
            }
          }
        }
        this.advance(rec, (a) => {
          for (const p of parties) rec.parties.set(String(p["partyId"]), clone(p));
          a["parties"] = [...rec.parties.values()].map((p) => {
            const shown = clone<JsonObject>(p);
            if (Array.isArray(shown["identifiers"])) {
              shown["identifiers"] = (shown["identifiers"] as JsonObject[]).map((x) => ({ type: x["type"] as string, maskedValue: maskOf(String(x["value"] ?? x["maskedValue"] ?? "")) }));
            }
            return shown;
          });
          if (isObj(m["fatcaCrsDeclaration"])) a["fatcaCrsDeclaration"] = clone(m["fatcaCrsDeclaration"]);
          if (correcting) {
            // The correction the action asked for: KYC resumes on the same application.
            a["state"] = "KYC_PENDING";
            a["obligedParty"] = "A-01 investor";
            delete a["actionRequired"];
          }
        });
        return { kind: "async", followUps: [this.callback(msg, cb, app)] };
      }
      case "nominee_register": {
        this.advance(rec, (a) => {
          if (isObj(m["noNomineeDeclaration"])) {
            rec.noNomineeDeclaration = clone(m["noNomineeDeclaration"]);
            delete rec.nomination;
            a["noNomineeDeclaration"] = clone(m["noNomineeDeclaration"]);
            delete a["nomination"];
          } else {
            rec.nomination = clone(m);
            delete rec.noNomineeDeclaration;
            a["nomination"] = clone(m);
            delete a["noNomineeDeclaration"];
          }
        });
        return { kind: "async", followUps: [this.callback(msg, cb, app)] };
      }
      case "application_cancel": {
        const realised = rec.paymentInstruction?.["state"] === "REALISED";
        this.advance(rec, (a) => {
          a["state"] = rec.paymentInstruction ? "REFUND_PENDING" : "CANCELLED";
          a["obligedParty"] = "N-02 DEPOSIT_ISSUER";
          // REFUND_PENDING: the issuer owes the refund, by the refund's own deadline (T+2 after an investor's cancellation).
          if (realised) a["slaDeadline"] = istTimestamp(addBusinessDays(this.now(), 2));
        });
        if (realised) this.raiseRefund(rec, "INVESTOR_CANCELLATION", 2);
        return { kind: "async", followUps: [this.callback(msg, cb, app)] };
      }
      case "eligibility_check": {
        // Gated: a GRANTED ELIGIBILITY_CHECK consent naming this issuer (x-fd-precondition).
        const refused = this.consentRefusal(msg, String(m["consentId"] ?? ""), ["ELIGIBILITY_CHECK"]);
        if (refused) return fail(refused);
        const pans = panList(m["identifiers"]);
        const known = pans.some((p) => this.knownPans.has(p)); // P-10
        const eligibility: JsonObject = { status: known ? "ETB_CONFIRMED" : "NTB_CONFIRMED", determinedAt: istTimestamp(this.now()), prefillAvailable: false };
        this.advance(rec, (a) => {
          a["eligibility"] = eligibility;
        });
        return { kind: "async", followUps: [this.callback(msg, cb, app, undefined, { eligibility: clone(eligibility) })] };
      }
      default: {
        // kyc_initiate, kyc_assertion_submit, account_link, payment_report:
        // accepted, and the version moves on — an accepted submission is a change.
        const script = this.scripts.get(rec.transactionId);
        this.advance(rec, (a) => {
          if (action === "account_link" && isObj(m["account"])) a["fundingAccount"] = maskAccount(m["account"] as JsonObject);
          if (action === "kyc_initiate" && script) {
            // P-14: the issuer-hosted KYC is pending until on_kyc_status.
            a["state"] = "KYC_PENDING";
            a["obligedParty"] = "A-01 investor";
          }
        });
        const plan = this.callback(msg, cb, app);
        if (action === "kyc_initiate" && script?.holdKycCallbackMs !== undefined) plan.delayMs = script.holdKycCallbackMs;
        return { kind: "async", followUps: [plan] };
      }
    }
  }

  /** P-4: realise the payment, then book the deposit, as webhooks to the investor app. */
  private realiseAndBook(rec: AppRecord): OutboundPlan[] {
    const delay = this.opts.realisationDelayMs ?? 1000;
    const status = this.realise(rec, delay);
    const booked = this.bookedWebhook(rec);
    status.delayMs = delay;
    booked.delayMs = delay + 300;
    return [status, booked];
  }

  /** The payment realised: the application FUNDED, and its on_payment_status. */
  private realise(rec: AppRecord, inMs = 0): OutboundPlan {
    const pi = rec.paymentInstruction!;
    pi["state"] = "REALISED";
    pi["realisedAt"] = istTimestamp(new Date(this.now().getTime() + inMs));
    this.advance(rec, (a) => {
      a["state"] = "FUNDED";
      a["obligedParty"] = "N-02 DEPOSIT_ISSUER";
    });
    return this.webhook(rec, "on_payment_status", (m) => {
      m["paymentInstruction"] = clone(pi);
      delete m["error"];
      delete m["reconciliation"];
    });
  }

  /** The deposit booked: the application BOOKED, and its on_deposit_booked. */
  private bookedWebhook(rec: AppRecord): OutboundPlan {
    const deposit = this.book(rec);
    this.advance(rec, (a) => {
      a["state"] = "BOOKED";
      a["depositId"] = deposit["depositId"] as string;
      delete a["obligedParty"];
      delete a["slaDeadline"];
    });
    return this.webhook(rec, "on_deposit_booked", (m) => {
      m["deposit"] = deposit;
      m["nomineeAcknowledgement"] = this.acknowledgement(rec);
      delete m["receipt"];
    });
  }

  /** An issuer-initiated webhook on `rec` to its investor app, in the flow's transaction. */
  private webhook(rec: AppRecord, action: string, fill: (m: JsonObject) => void): OutboundPlan {
    const app = rec.application;
    const body = personalize(this.opts.templates.templates[action]!.request!.body, { ids: { applicationId: String(app["applicationId"]) }, advanceVersion: false });
    const m = body["message"] as JsonObject;
    m["application"] = clone(app);
    fill(m);
    (body["fdEnvelope"] as JsonObject)["correlation"] = {
      applicationId: app["applicationId"] as string,
      quoteId: app["quoteId"] as string,
      ...(typeof app["depositId"] === "string" ? { depositId: app["depositId"] } : {}),
      applicationVersion: app["version"] as number,
    };
    (body["context"] as JsonObject)["transaction_id"] = rec.transactionId;
    return { action, toUri: rec.investor.uri, toSubscriberId: rec.investor.subscriberId, body, delayMs: 0 };
  }

  // ── scripted transactions (P-14) and re-quotes (P-13) ─────────────────────────────────

  /** Marks a transaction as scripted: its issuer-initiated steps are sent by `push()`. */
  script(transactionId: string, script: Script = {}): void {
    this.scripts.set(transactionId, script);
  }

  /** The application a scripted transaction is about (the latest one created in it). */
  applicationIn(transactionId: string): string | undefined {
    let found: string | undefined;
    for (const [id, rec] of this.apps) if (rec.transactionId === transactionId) found = id;
    return found;
  }

  /** P-13: a re-quote of an application's current quote re-binds the application to it. */
  private rebind(msg: InboundMessage, previousQuoteId: string, quote: JsonObject): void {
    const m = msg.body!["message"] as JsonObject;
    for (const [id, rec] of this.apps) {
      if (rec.application["quoteId"] !== previousQuoteId || rec.holder !== msg.signer.subscriberId) continue;
      if (typeof m["applicationId"] === "string" && m["applicationId"] !== id) continue;
      if (["REJECTED", "CANCELLED", "BOOKED", "REFUNDED", "ABANDONED"].includes(String(rec.application["state"]))) continue;
      ((a: JsonObject) => {
        a["quoteId"] = quote["quoteId"] as string;
        a["quoteDigest"] = clone(quote["termsDigest"]);
        a["depositTerms"] = { ...clone<JsonObject>(a["depositTerms"]), principal: clone(quote["requestedAmount"]), tenure: clone(quote["tenure"]), payoutFrequency: quote["payoutFrequency"]! };
        a["expiresAt"] = String(quote["validTill"]);
        if (a["state"] === "QUOTE_EXPIRED") {
          a["state"] = rec.stateBeforeExpiry ?? "QUOTED";
          a["obligedParty"] = "A-01 investor";
          a["slaDeadline"] = String(quote["validTill"]);
          delete rec.stateBeforeExpiry;
        }
      })(rec.application);
      rec.quote = quote;
    }
  }

  /** A scenario's quote expiry (scenario 6): the application's quote is past validTill from now on. */
  expireQuote(applicationId: string): void {
    const rec = this.apps.get(applicationId);
    if (!rec) throw new Error(`no application ${applicationId}`);
    const past = istTimestamp(new Date(this.now().getTime() - 1000));
    rec.quote = { ...rec.quote, validTill: past };
    const held = this.quotes.get(String(rec.quote["quoteId"]));
    if (held) held.quote = rec.quote;
  }

  /**
   * The issuer-initiated step `action` on a scripted application, as its state calls for it.
   * Returns the webhook(s) to send, or how long to wait first (a window that has not lapsed).
   */
  push(applicationId: string, action: string): { plans: OutboundPlan[] } | { waitMs: number } {
    const rec = this.apps.get(applicationId);
    if (!rec) throw new Error(`no application ${applicationId}`);
    const app = rec.application;
    const state = String(app["state"]);
    const now = this.now();
    const refuse = (): never => {
      throw new Error(`${action} does not follow from application ${applicationId} in ${state}`);
    };
    switch (action) {
      case "on_kyc_status": {
        if (state !== "KYC_PENDING") refuse();
        const assertion: JsonObject = {
          assertionId: `KYC-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
          partyId: firstParty(app),
          method: "ISSUER_HOSTED",
          performedBy: this.opts.identity.subscriberId,
          performedAt: istTimestamp(now),
          status: "COMPLETED",
          validUntil: istTimestamp(new Date(now.getTime() + 10 * 365 * 86_400_000)),
          acceptedByIssuer: true,
          isVkyc: false,
          evidenceRefs: [`KYC-SESSION-${randomUUID().slice(0, 8).toUpperCase()}`],
        };
        this.advance(rec, (a) => {
          a["state"] = "KYC_COMPLETE";
          a["obligedParty"] = "N-01 INVESTOR_APP";
          delete a["slaDeadline"];
          a["kycAssertions"] = [...(Array.isArray(a["kycAssertions"]) ? (a["kycAssertions"] as JsonObject[]) : []), assertion];
        });
        return {
          plans: [
            this.webhook(rec, "on_kyc_status", (m) => {
              m["kycAssertion"] = clone(assertion);
              delete m["actionRequired"];
              delete m["error"];
            }),
          ],
        };
      }
      case "on_action_required": {
        let entry: JsonObject;
        if (state === "KYC_PENDING") {
          // KYC review: a document to resubmit (scenario 8).
          const t = this.opts.templates.templates["on_action_required"]!.request!.body as JsonObject;
          entry = { ...clone<JsonObject>(((t["message"] as JsonObject)["actionRequired"] as JsonObject[])[0]), deadline: istTimestamp(new Date(now.getTime() + 24 * 3_600_000)), obligedParty: "A-01 investor", reference: `DOC-WB-${randomUUID().slice(0, 8).toUpperCase()}` };
          this.advance(rec, (a) => {
            a["state"] = "ACTION_REQUIRED";
            a["obligedParty"] = "A-01 investor";
            a["slaDeadline"] = entry["deadline"] as string;
            a["actionRequired"] = [clone(entry)];
          });
        } else if (state === "VERIFICATION_PENDING") {
          // The VKYC stage after funding (scenarios 11 and 101).
          entry = {
            actionType: "COMPLETE_VKYC",
            description: "Complete the video KYC on the issuer's hosted flow before the deadline; otherwise the funds are refunded to the source account.",
            obligedParty: "A-01 investor",
            deadline: String(app["slaDeadline"]),
            reference: `VKYC-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
            actionUrl: `${this.opts.identity.uri.replace(/\/+$/, "")}/vkyc/${applicationId}`,
          };
          this.advance(rec, (a) => {
            a["actionRequired"] = [clone(entry)];
          });
        } else return refuse();
        return { plans: [this.webhook(rec, "on_action_required", (m) => (m["actionRequired"] = [clone(entry)]))] };
      }
      case "on_application_state_change": {
        if (state === "FUNDED") {
          this.advance(rec, (a) => {
            a["state"] = "VERIFICATION_PENDING";
            a["obligedParty"] = "A-01 investor";
            a["slaDeadline"] = istTimestamp(new Date(now.getTime() + (this.opts.vkycWindowMs ?? VKYC_WINDOW_MS)));
            // While VERIFICATION_PENDING the application carries its VKYC stage: the investor owes the next move.
            a["stageStatus"] = [...stagesOtherThan(a, "VKYC"), { stage: "VKYC", partyId: firstParty(a), status: "PENDING", obligedParty: "A-01 investor", mode: "ISSUER_HOSTED", updatedAt: istTimestamp(now) }];
          });
        } else if (state === "VERIFICATION_PENDING") {
          const wait = Date.parse(String(app["slaDeadline"])) - now.getTime();
          if (wait > 0) return { waitMs: wait };
          // The VKYC window lapsed: the funds go back (refund trigger VKYC_WINDOW_LAPSED).
          this.advance(rec, (a) => {
            a["state"] = "REFUND_PENDING";
            a["obligedParty"] = "N-02 DEPOSIT_ISSUER";
            // The issuer owes the refund, by the refund's own deadline (T+1 for a lapse), not the lapsed window's.
            a["slaDeadline"] = istTimestamp(addBusinessDays(now, 1));
            delete a["actionRequired"];
            a["stageStatus"] = [...stagesOtherThan(a, "VKYC"), { stage: "VKYC", partyId: firstParty(a), status: "EXPIRED", updatedAt: istTimestamp(now) }];
          });
          this.raiseRefund(rec, "VKYC_WINDOW_LAPSED", 1);
        } else return refuse();
        return { plans: [this.webhook(rec, "on_application_state_change", () => {})] };
      }
      case "on_refund_status": {
        const refund = rec.refunds.at(-1);
        if (!refund) return refuse();
        if (refund["state"] === "PENDING") {
          refund["state"] = "INITIATED";
          refund["initiatedAt"] = istTimestamp(now);
        } else if (refund["state"] === "INITIATED") {
          refund["state"] = "COMPLETED";
          refund["completedAt"] = istTimestamp(now);
          refund["providerReference"] = `UTR-WB-${randomUUID().slice(0, 10).toUpperCase()}`;
          this.advance(rec, (a) => {
            a["state"] = "REFUNDED";
            delete a["obligedParty"];
            delete a["slaDeadline"];
          });
        } else return refuse();
        return { plans: [this.webhook(rec, "on_refund_status", (m) => (m["refund"] = clone(refund)))] };
      }
      case "on_payment_status":
        if (rec.paymentInstruction?.["state"] !== "PENDING") refuse();
        return { plans: [this.realise(rec)] };
      case "on_deposit_booked":
        if (state !== "FUNDED") refuse();
        return { plans: [this.bookedWebhook(rec)] };
      case "on_lifecycle_event": {
        // P-15: an INTEREST_ACCRUED event on the booked deposit, computed to today (never before its value date).
        const dep = typeof app["depositId"] === "string" ? this.deposits.get(app["depositId"]) : undefined;
        if (!dep) refuse();
        const basis = this.depositBasis(dep!.deposit);
        const today = this.today();
        const on = daysBetween(today, basis.valueDate) > 0 ? basis.valueDate : today;
        const gross = accrue(basis, on).interest;
        const event: JsonObject = {
          eventId: `EVT-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
          depositId: dep!.deposit["depositId"] as string,
          eventType: "INTEREST_ACCRUED",
          eventDate: formatDate(on),
          valueDate: formatDate(on),
          emittedAt: istTimestamp(now),
          amounts: { gross: money(gross), tds: money(Ratio.ZERO), net: money(gross) },
          state: String(dep!.deposit["state"]),
        };
        dep!.events.push(clone(event));
        const plan = this.webhook(rec, "on_lifecycle_event", (m) => {
          for (const k of Object.keys(m)) delete m[k];
          m["event"] = clone(event);
        });
        (plan.body["fdEnvelope"] as JsonObject)["correlation"] = { depositId: event["depositId"] as string, eventId: event["eventId"] as string };
        return { plans: [plan] };
      }
      case "on_grievance_status": {
        // P-15: the issuer works the latest grievance on this application or its deposit, one state per update:
        // ACKNOWLEDGED → IN_PROGRESS → RESOLVED.
        const refs = new Set([applicationId, ...(typeof app["depositId"] === "string" ? [app["depositId"]] : [])]);
        const g = [...this.grievances.values()].filter((x) => x.holder === rec.holder && refs.has(String(x.grievance["subjectRef"]))).at(-1);
        if (!g) refuse();
        const grievance = g!.grievance;
        if (grievance["state"] === "ACKNOWLEDGED" || grievance["state"] === "RAISED") {
          grievance["state"] = "IN_PROGRESS";
          grievance["obligedParty"] = "N-02 DEPOSIT_ISSUER";
        } else if (grievance["state"] === "IN_PROGRESS") {
          grievance["state"] = "RESOLVED";
          grievance["obligedParty"] = "A-01 investor";
          grievance["resolution"] = { outcome: "NO_ACTION_REQUIRED", resolvedAt: istTimestamp(now), description: "Reviewed by the workbench issuer: the application and its funds are as recorded; nothing to remedy." };
        } else refuse();
        const plan = this.webhook(rec, "on_grievance_status", (m) => {
          for (const k of Object.keys(m)) delete m[k];
          m["grievance"] = clone(grievance);
        });
        (plan.body["fdEnvelope"] as JsonObject)["correlation"] = { applicationId, grievanceId: grievance["grievanceId"] as string };
        return { plans: [plan] };
      }
      case "on_sla_escalation": {
        // P-15: the application sits in a non-terminal state past its slaDeadline; sent once the deadline passes.
        if (typeof app["slaDeadline"] !== "string" || typeof app["obligedParty"] !== "string") refuse();
        const wait = Date.parse(String(app["slaDeadline"])) - now.getTime();
        if (wait > 0) return { waitMs: wait };
        const plan = this.webhook(rec, "on_sla_escalation", (m) => {
          for (const k of Object.keys(m)) delete m[k];
          Object.assign(m, { subjectRef: applicationId, subjectType: "APPLICATION", state, obligedParty: String(app["obligedParty"]), slaDeadline: String(app["slaDeadline"]), breachedAt: istTimestamp(now), escalationLevel: 1 });
        });
        return { plans: [plan] };
      }
      default:
        throw new Error(`the issuer does not initiate ${action}`);
    }
  }

  /** A refund to the source account, owed by the issuer within `businessDays` (on_refund_status's triggers). */
  private raiseRefund(rec: AppRecord, trigger: string, businessDays: number): void {
    const pi = rec.paymentInstruction!;
    const source = isObj(pi["sourceAccount"]) ? maskAccount(pi["sourceAccount"] as JsonObject) : isObj(rec.application["fundingAccount"]) ? clone<JsonObject>(rec.application["fundingAccount"]) : undefined;
    rec.refunds.push({
      refundId: `RFD-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
      applicationId: rec.application["applicationId"] as string,
      paymentInstructionId: pi["paymentInstructionId"] as string,
      trigger,
      amount: clone(pi["amount"]),
      ...(source ? { destinationAccount: source } : {}),
      state: "PENDING",
      obligedParty: "N-02 DEPOSIT_ISSUER",
      slaDeadline: istTimestamp(addBusinessDays(this.now(), businessDays)),
    });
  }

  private acknowledgement(rec: AppRecord): JsonObject {
    const at = istTimestamp(this.now());
    if (rec.nomination) {
      const n = rec.nomination;
      return {
        acknowledged: true,
        acknowledgedAt: at,
        nomineeRegistrationReference: `NOM-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
        mode: (n["mode"] as string) ?? "SIMULTANEOUS",
        nominees: ((n["nominees"] as JsonObject[]) ?? []).map((p) => ({
          partyId: p["partyId"] as string,
          name: p["name"] as string,
          ...(typeof p["nomineeAllocationPercent"] === "number" ? { allocationPercent: p["nomineeAllocationPercent"] } : {}),
          ...(typeof p["sequence"] === "number" ? { sequence: p["sequence"] } : {}),
          isMinor: p["entityClass"] === "INDIVIDUAL_MINOR",
        })),
      };
    }
    return { acknowledged: true, acknowledgedAt: at, ...(rec.noNomineeDeclaration ? { noNomineeDeclaration: clone(rec.noNomineeDeclaration) } : {}) };
  }

  /** The deposit, booked on the quote's value date at the quoted rate (P-1): the binding guarantee. */
  private book(rec: AppRecord): JsonObject {
    const q = rec.quote;
    const qd = this.quotes.get(String(q["quoteId"]))!;
    const payout = String(q["payoutFrequency"]) as PayoutFrequency;
    const basis = this.schemeBasis(amountOf(q["requestedAmount"]), rateOf(q["interestRate"]), qd.valueDate, payout);
    const tenure = tenureOf(q["tenure"]);
    const maturity = addTenure(qd.valueDate, tenure.duration, tenure.unit);
    const acc = accrue(basis, maturity);
    const app = rec.application;
    const depositId = `FD-WB-${String(Date.now()).slice(-10)}`;
    const insurance = this.scheme["depositInsurance"] as JsonObject;
    const limit = insurance["coverageLimit"] ? amountOf(insurance["coverageLimit"]) : undefined;
    const covered = limit && basis.principal.cmp(limit) > 0 ? limit : basis.principal;
    const deposit: JsonObject = {
      depositId,
      issuerReferenceNumber: `WB/FD/${depositId.slice(-6)}`,
      applicationId: app["applicationId"] as string,
      quoteId: q["quoteId"] as string,
      quoteDigest: clone(q["termsDigest"]),
      schemeId: q["schemeId"] as string,
      rateCardId: q["rateCardId"] as string,
      issuerSubscriberId: this.opts.identity.subscriberId,
      state: "BOOKED",
      principal: money(basis.principal),
      rate: clone(q["interestRate"]),
      effectiveYield: clone(q["effectiveYield"]),
      tenure,
      compounding: clone(this.scheme["compounding"]),
      payoutFrequency: payout,
      bookingDate: formatDate(qd.valueDate),
      valueDate: formatDate(qd.valueDate),
      maturityDate: formatDate(maturity),
      maturityAmount: money(acc.balance),
      maturityInstruction: clone((app["depositTerms"] as JsonObject)["maturityInstruction"]),
      prematureWithdrawalTerms: clone(q["prematureWithdrawalTerms"]),
      ...(q["partialWithdrawalTerms"] ? { partialWithdrawalTerms: clone(q["partialWithdrawalTerms"]) } : {}),
      payoutSchedule: payout === "CUMULATIVE" ? [] : acc.lines.map((l) => ({ dueDate: formatDate(l.end), grossInterest: money(l.interest), status: "SCHEDULED" })),
      ...(isObj(app["fundingAccount"]) ? { linkedAccount: clone(app["fundingAccount"]) } : {}),
      ...(rec.nomination ? { nomination: clone(rec.nomination) } : rec.noNomineeDeclaration ? { noNomineeDeclaration: clone(rec.noNomineeDeclaration) } : {}),
      parties: clone(app["parties"]),
      insuranceCoverage: insurance["covered"]
        ? { covered: true, scheme: insurance["scheme"] as string, coverageLimit: clone(insurance["coverageLimit"]), coveredAmount: money(covered), uncoveredAmount: money(basis.principal.sub(covered)) }
        : { covered: false },
    };
    const pans = [...rec.parties.values()].flatMap((p) => panList(p["identifiers"]));
    for (const pan of pans) this.knownPans.add(pan); // P-10: a booked holder has done KYC with this issuer
    this.deposits.set(depositId, { deposit, holder: rec.holder, category: String(q["customerCategory"]), partialWithdrawals: 0, pans, documents: [], events: [] });
    return deposit;
  }

  /** application_read (SYNC GET): the ledger's application. */
  read(msg: InboundMessage): InboundOutcome | undefined {
    const rec = this.apps.get(msg.params["applicationId"] ?? "");
    if (!rec) return this.unknown("application", msg.params["applicationId"] ?? ""); // P-6
    const foreign = this.notHolder(msg, rec.holder, `application ${String(rec.application["applicationId"])}`);
    if (foreign) return foreign;
    const body = personalize(this.opts.templates.templates["application_read"]!.response!.body, { ids: {}, advanceVersion: false });
    (body["message"] as JsonObject)["application"] = clone(rec.application);
    (body["fdEnvelope"] as JsonObject)["correlation"] = { applicationId: rec.application["applicationId"] as string, quoteId: rec.application["quoteId"] as string, applicationVersion: rec.application["version"] as number };
    return { kind: "sync", body };
  }

  // ── deposits ───────────────────────────────────────────────────────────────────────────

  private depositBasis(d: JsonObject): Basis {
    const c = d["compounding"] as JsonObject;
    return {
      principal: amountOf(d["principal"]),
      rate: rateOf(d["rate"]),
      valueDate: parseDate(String(d["valueDate"])),
      frequency: c["frequency"] as CompoundingFrequency,
      dayCount: c["dayCountConvention"] as DayCountConvention,
      rounding: c["roundingRule"] as RoundingRule,
      payout: String(d["payoutFrequency"]) as PayoutFrequency,
    };
  }

  depositRead(msg: InboundMessage): InboundOutcome | undefined {
    const rec = this.deposits.get(msg.params["depositId"] ?? "");
    if (!rec) return this.unknown("deposit", msg.params["depositId"] ?? "");
    const foreign = this.notHolder(msg, rec.holder, `deposit ${String(rec.deposit["depositId"])}`);
    if (foreign) return foreign;
    const body = personalize(this.opts.templates.templates["deposit_read"]!.response!.body, { ids: {}, advanceVersion: false });
    (body["message"] as JsonObject)["deposit"] = clone(rec.deposit);
    (body["fdEnvelope"] as JsonObject)["correlation"] = { depositId: rec.deposit["depositId"] as string };
    return { kind: "sync", body };
  }

  /** deposit_accrual_read (SYNC GET): interest from valueDate to asOf on the outstanding principal. */
  accrual(msg: InboundMessage): InboundOutcome | undefined {
    const rec = this.deposits.get(msg.params["depositId"] ?? "");
    if (!rec) return this.unknown("deposit", msg.params["depositId"] ?? "");
    const foreign = this.notHolder(msg, rec.holder, `deposit ${String(rec.deposit["depositId"])}`);
    if (foreign) return foreign;
    let asOf: CivilDate;
    try {
      asOf = msg.query["asOf"] ? parseDate(msg.query["asOf"]) : this.today();
    } catch {
      return { kind: "nack", code: "FD-PROTOCOL-9102", message: `asOf ${String(msg.query["asOf"])} is not an ISO date`, fieldPath: "/asOf" };
    }
    const basis = this.depositBasis(rec.deposit);
    const maturity = parseDate(String(rec.deposit["maturityDate"]));
    const until = daysBetween(asOf, maturity) < 0 ? maturity : daysBetween(asOf, basis.valueDate) > 0 ? basis.valueDate : asOf;
    const gross = accrue(basis, until).interest;
    const body = personalize(this.opts.templates.templates["deposit_accrual_read"]!.response!.body, { ids: {}, advanceVersion: false });
    body["message"] = {
      depositId: rec.deposit["depositId"] as string,
      asOf: formatDate(asOf),
      accruedGross: money(gross),
      tdsDeducted: money(Ratio.ZERO),
      accruedNet: money(gross),
      dayCountConvention: basis.dayCount,
    };
    (body["fdEnvelope"] as JsonObject)["correlation"] = { depositId: rec.deposit["depositId"] as string };
    return { kind: "sync", body };
  }

  /** servicing_request_preview (SYNC): a full or partial withdrawal, computed; anything else has no cost. */
  preview(msg: InboundMessage): InboundOutcome | undefined {
    const rec = this.deposits.get(msg.params["depositId"] ?? "");
    if (!rec) return this.unknown("deposit", msg.params["depositId"] ?? "");
    const foreign = this.notHolder(msg, rec.holder, `deposit ${String(rec.deposit["depositId"])}`);
    if (foreign) return foreign;
    const m = msg.body!["message"] as JsonObject;
    const type = String(m["requestType"]);
    const body = personalize(this.opts.templates.templates["servicing_request_preview"]!.response!.body, { ids: {}, advanceVersion: false });
    (body["fdEnvelope"] as JsonObject)["correlation"] = { depositId: rec.deposit["depositId"] as string };
    const supported = (this.scheme["capabilities"] as JsonObject)["servicingActionsSupported"] as string[];
    if (!supported.includes(type)) {
      return { kind: "nack", code: "FD-PARTICIPANT-0003", message: `this scheme does not declare ${type} in servicingActionsSupported`, fieldPath: "/message/requestType" };
    }
    if (type !== "PREMATURE_FULL_WITHDRAWAL" && type !== "PARTIAL_WITHDRAWAL") {
      body["message"] = { requestType: type, previewApplicable: false };
      return { kind: "sync", body };
    }
    const d = rec.deposit;
    if (!["ACTIVE", "BOOKED"].includes(String(d["state"]))) {
      return { kind: "nack", code: "FD-SERVICING-0011", message: `the deposit is ${String(d["state"])}` };
    }
    let asOf: CivilDate;
    try {
      asOf = typeof m["requestedEffectiveDate"] === "string" ? parseDate(m["requestedEffectiveDate"] as string) : this.today();
    } catch {
      return { kind: "nack", code: "FD-PROTOCOL-9102", message: "requestedEffectiveDate is not an ISO date", fieldPath: "/message/requestedEffectiveDate" };
    }
    const basis = this.depositBasis(d);
    const maturity = parseDate(String(d["maturityDate"]));
    if (daysBetween(basis.valueDate, asOf) < 0 || daysBetween(asOf, maturity) <= 0) {
      return { kind: "nack", code: "FD-SERVICING-0011", message: `${formatDate(asOf)} is not between the value date and maturity` };
    }
    const pwt = withdrawalTermsOf(d["prematureWithdrawalTerms"] as JsonObject);
    const lockIn = this.scheme["lockInPeriod"] ? tenureOf(this.scheme["lockInPeriod"]) : undefined;
    const original = d["originalPrincipal"] ? amountOf(d["originalPrincipal"]) : basis.principal;
    const amount = type === "PARTIAL_WITHDRAWAL" ? amountOf(m["amount"]) : basis.principal;

    const SERVICING: Record<string, string> = {
      PREVIEW_EXPIRED: "FD-SERVICING-0001",
      PARTIAL_WITHDRAWAL_NOT_PERMITTED: "FD-SERVICING-0003",
      WITHIN_LOCK_IN: "FD-SERVICING-0005",
      WITHDRAWAL_LIMIT_REACHED: "FD-SERVICING-0006",
      WITHDRAWAL_BELOW_MINIMUM: "FD-SERVICING-0007",
      WITHDRAWAL_ABOVE_MAXIMUM: "FD-SERVICING-0008",
      WITHDRAWAL_NOT_IN_MULTIPLES: "FD-SERVICING-0009",
      REMAINDER_BELOW_MINIMUM: "FD-SERVICING-0010",
      SERVICING_NOT_PERMITTED_IN_STATE: "FD-SERVICING-0011",
    };
    const rejections =
      type === "PARTIAL_WITHDRAWAL"
        ? checkPartial(partialTermsOf(d["partialWithdrawalTerms"] as JsonObject | undefined), {
            basis,
            originalPrincipal: original,
            amount,
            asOf,
            schemeMinimum: amountOf((this.scheme["amountBounds"] as JsonObject)["min"]),
            ...(lockIn ? { lockIn } : {}),
            withdrawalsSoFar: rec.partialWithdrawals,
            amountPath: "/message/amount",
          })
        : checkFull(pwt, basis, asOf, lockIn);
    if (rejections.length > 0) {
      const r = rejections[0]!;
      return { kind: "nack", code: SERVICING[r.reason]!, message: `${r.reason.replace(/_/g, " ").toLowerCase()} (${formatDate(asOf)})`, ...(r.fieldPath ? { fieldPath: r.fieldPath } : {}) };
    }

    const runDays = daysBetween(basis.valueDate, asOf);
    // The run period is priced from the booked card, in the slab rateSlabBasis names.
    const slabBasis = (d["prematureWithdrawalTerms"] as JsonObject)["rateSlabBasis"];
    const slabAmount = slabBasis === "AMOUNT_WITHDRAWN" ? amount : original;
    const runRate = this.cardRate(rec.category, basis.payout, slabAmount, basis.valueDate, runDays);
    const lowest = lowestRate(this.rateCard, rec.category, basis.payout);
    const selected = selectBand(pwt, basis.valueDate, asOf);
    const cardRate = selected?.rateApplicable === "LOWEST_CARD_RATE_LESS_PENALTY" ? lowest : runRate;
    if (!cardRate) return { kind: "nack", code: "FD-PRODUCT-9002", message: `the booked rate card has no rate for a ${runDays}-day run` };
    const fig = withdrawalFigures({ basis, amount, asOf, terms: pwt, cardRate, interestPaidOnDeposit: interestPaidBy(basis, asOf, maturity) });

    const previewId = `PRV-WB-${randomUUID().slice(0, 8).toUpperCase()}`;
    const preview: JsonObject = {
      previewId,
      closureType: type,
      withdrawalBasis: typeof m["withdrawalBasis"] === "string" ? (m["withdrawalBasis"] as string) : "STANDARD",
      asOfDate: formatDate(asOf),
      principal: money(fig.principal),
      principalRemaining: money(fig.principalRemaining),
      contractedRate: clone(d["rate"]),
      ...(fig.band ? { bandApplied: bandJson(d["prematureWithdrawalTerms"] as JsonObject, fig.band) } : {}),
      rateApplied: rateJson(fig.rateApplied),
      penaltyBasis: fig.penaltyBasis,
      penaltyApplied: money(fig.penaltyApplied),
      interestAlreadyPaid: money(fig.interestAlreadyPaid),
      interestPayable: money(fig.interestPayable),
      excessInterestRecovered: money(fig.excessInterestRecovered),
      charges: money(fig.charges),
      tdsDeducted: money(fig.tdsDeducted),
      netPayable: money(fig.netPayable),
      validUntil: istTimestamp(new Date(this.now().getTime() + 30 * 60_000)), // P-7
    };
    if (type === "PARTIAL_WITHDRAWAL") {
      const pt = d["partialWithdrawalTerms"] as JsonObject;
      const treatment = String(pt["remainderTreatment"]) as "CONTINUES_AT_CONTRACTED_RATE" | "REPRICED_FOR_REMAINING_AMOUNT" | "REBOOKED";
      const tenureDays = daysBetween(basis.valueDate, maturity);
      const rate =
        treatment === "CONTINUES_AT_CONTRACTED_RATE"
          ? undefined
          : this.cardRate(rec.category, basis.payout, fig.principalRemaining, treatment === "REBOOKED" ? asOf : basis.valueDate, treatment === "REBOOKED" ? daysBetween(asOf, maturity) : tenureDays);
      if (treatment !== "CONTINUES_AT_CONTRACTED_RATE" && !rate) return { kind: "nack", code: "FD-PRODUCT-9002", message: "the booked rate card has no rate for the remainder" };
      const rest = remainder(basis, fig.principalRemaining, asOf, maturity, treatment, rate);
      preview["remainder"] = {
        treatment,
        rate: rateJson(rest.rate),
        maturityDate: formatDate(rest.maturityDate),
        maturityAmount: money(rest.maturityAmount),
        payoutSchedule: rest.payoutSchedule.map((l) => ({ dueDate: formatDate(l.end), grossInterest: money(l.interest) })),
      };
    }
    this.previews.set(previewId, preview);
    body["message"] = { requestType: type, previewApplicable: true, closurePreview: preview };
    return { kind: "sync", body };
  }

  // ── what the issuer holds (P-6, P-8) ───────────────────────────────────────────────────

  /** FD-PROTOCOL-9111: the issuer does not hold the object named. */
  private unknown(what: string, id: string, fieldPath?: string): InboundOutcome {
    return { kind: "nack", code: "FD-PROTOCOL-9111", message: `this issuer holds no ${what} ${id || "(none named)"}`, ...(fieldPath ? { fieldPath } : {}) };
  }

  /** A SYNC answer from the action's template, with `message` replaced. */
  private answer(action: string, message: JsonObject, correlation: JsonObject): InboundOutcome {
    const body = personalize(this.opts.templates.templates[action]!.response!.body, { ids: {}, advanceVersion: false });
    body["message"] = message;
    (body["fdEnvelope"] as JsonObject)["correlation"] = correlation;
    return { kind: "sync", body };
  }

  /** The callback answering `msg`, from its template, with `message` replaced. */
  private reply(msg: InboundMessage, message: JsonObject, correlation: JsonObject): InboundOutcome {
    const ctx = msg.body!["context"] as JsonObject;
    const cbAction = msg.route.callback!;
    const body = personalize(this.opts.templates.templates[cbAction]!.request!.body, { ids: {}, advanceVersion: false });
    body["message"] = message;
    (body["fdEnvelope"] as JsonObject)["correlation"] = correlation;
    return {
      kind: "async",
      followUps: [
        {
          action: cbAction,
          toUri: String(ctx["bap_uri"]),
          toSubscriberId: String(ctx["bap_id"]),
          body,
          inReplyTo: { messageId: String(ctx["message_id"]), transactionId: String(ctx["transaction_id"]), context: ctx },
          delayMs: this.opts.callbackDelayMs ?? 300,
        },
      ],
    };
  }

  /**
   * The spec's consent gate (x-fd-precondition): a GRANTED consent naming this issuer, of one of
   * `purposes`, within its validity, registered by the caller. Undefined when it holds.
   */
  private consentRefusal(msg: InboundMessage, consentId: string, purposes: string[]): Err | undefined {
    const rec = this.consents.get(consentId);
    const fail = (why: string): Err => ({ code: "FD-CONSENT-9001", message: `consent ${consentId || "(none)"} ${why}`, fieldPath: "/message/consentId" });
    if (!rec) return fail("is not registered with this issuer");
    if (rec.holder !== msg.signer.subscriberId) return fail(`was not registered by ${msg.signer.subscriberId}`);
    const c = rec.consent;
    if (c["state"] !== "GRANTED") return fail(`is ${String(c["state"])}`);
    if (!purposes.includes(String(c["purpose"]))) return fail(`is for ${String(c["purpose"])}; this needs ${purposes.join(" or ")}`);
    const now = this.now().getTime();
    if (now < Date.parse(String(c["validFrom"])) || now > Date.parse(String(c["validUntil"]))) return fail(`is outside its validity (${String(c["validFrom"])} – ${String(c["validUntil"])})`);
    return undefined;
  }

  quoteRead(msg: InboundMessage): InboundOutcome {
    const id = msg.params["quoteId"] ?? "";
    const q = this.quotes.get(id);
    if (!q) return this.unknown("quote", id);
    if (q.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `quote ${id} was not issued to ${msg.signer.subscriberId}` };
    return this.answer("quote_read", { quote: clone(q.quote) }, { quoteId: id });
  }

  /** consent_grant (SYNC): registers consents naming this issuer. */
  consentGrant(msg: InboundMessage): InboundOutcome {
    const list = ((msg.body!["message"] as JsonObject)["consents"] as JsonObject[]) ?? [];
    for (let i = 0; i < list.length; i++) {
      const c = list[i]!;
      if (c["grantedTo"] !== this.opts.identity.subscriberId) {
        return { kind: "nack", code: "FD-CONSENT-9001", message: `consent ${String(c["consentId"])} names ${String(c["grantedTo"])}, not this issuer (${this.opts.identity.subscriberId})`, fieldPath: `/message/consents/${i}/grantedTo` };
      }
      if (c["state"] !== "GRANTED") return { kind: "nack", code: "FD-CONSENT-9001", message: `consent ${String(c["consentId"])} is ${String(c["state"])}; only a GRANTED consent can be registered`, fieldPath: `/message/consents/${i}/state` };
      const held = this.consents.get(String(c["consentId"]));
      if (held && held.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `consent ${String(c["consentId"])} was registered by another investor app` };
    }
    for (const c of list) this.consents.set(String(c["consentId"]), { consent: clone(c), holder: msg.signer.subscriberId });
    return this.answer("consent_grant", { consents: list.map((c) => clone<JsonObject>(this.consents.get(String(c["consentId"]))!.consent)) }, {});
  }

  /** consent_withdraw (ASYNC): stops processing under the consent, per its declared consequences. */
  consentWithdraw(msg: InboundMessage): InboundOutcome {
    const id = msg.params["consentId"] ?? "";
    const rec = this.consents.get(id);
    if (!rec) return this.unknown("consent", id);
    if (rec.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `consent ${id} was registered by another investor app` };
    rec.consent["state"] = "WITHDRAWN";
    const OUTCOME: Record<string, string> = { PROCESSING_STOPS: "PROCESSING_STOPPED", DATA_PURGED: "PURGED", CANNOT_BE_UNWOUND: "CANNOT_BE_UNWOUND", RETAINED_UNDER_OBLIGATION: "RETAINED_UNDER_OBLIGATION" };
    const declared = (rec.consent["withdrawalConsequences"] as JsonObject[] | undefined) ?? [];
    const consequences = ((rec.consent["dataCategories"] as string[]) ?? []).map((cat) => {
      const d = declared.find((x) => x["dataCategory"] === cat);
      const outcome = d ? (OUTCOME[String(d["consequence"])] ?? "PROCESSING_STOPPED") : "PROCESSING_STOPPED";
      return { dataCategory: cat, outcome, ...(outcome === "CANNOT_BE_UNWOUND" || outcome === "RETAINED_UNDER_OBLIGATION" ? { regulatoryBasis: String(d?.["explanation"] ?? "as disclosed at capture") } : {}) } as JsonObject;
    });
    return this.reply(msg, { consent: clone(rec.consent), consequences }, {});
  }

  /** application_resume (SYNC): the application and the next action (P-9). */
  resume(msg: InboundMessage): InboundOutcome {
    const id = msg.params["applicationId"] ?? "";
    const rec = this.apps.get(id);
    if (!rec) return this.unknown("application", id);
    const foreign = this.notHolder(msg, rec.holder, `application ${id}`);
    if (foreign) return foreign;
    const token = (msg.body!["message"] as JsonObject)["resumeToken"];
    if (token !== rec.application["resumeToken"]) return this.unknown("application with that resume token for", id, "/message/resumeToken");
    const state = String(rec.application["state"]);
    const quoteStillValid = this.now().getTime() <= Date.parse(String(rec.quote["validTill"]));
    const etb = (this.scheme["capabilities"] as JsonObject)["etbCheckSupported"] === true && !isObj(rec.application["eligibility"]);
    const next: Record<string, string> = {
      DRAFT: "application_create",
      QUOTED: etb ? "eligibility_check" : "party_submit",
      PARTY_PENDING: "party_submit",
      CONSENT_PENDING: "consent_grant",
      KYC_PENDING: "kyc_initiate",
      KYC_COMPLETE: "application_confirm",
      FUNDING_PENDING: "payment_instruct",
      QUOTE_EXPIRED: "quote_request",
      BOOKED: "deposit_read",
    };
    const terminal = ["BOOKED", "REJECTED", "CANCELLED", "REFUNDED", "ABANDONED"].includes(state);
    const application = clone<JsonObject>(rec.application);
    // An expired quote: the spec names RE_QUOTE as the required action; the application keeps its id.
    const requote = !quoteStillValid && !terminal;
    if (requote) {
      const actions = Array.isArray(application["actionRequired"]) ? (application["actionRequired"] as JsonObject[]) : [];
      actions.push({ actionType: "RE_QUOTE", description: "The quote has expired. Request a new quote; this application keeps its parties, consents and KYC.", obligedParty: "N-01 INVESTOR_APP", deadline: String(application["expiresAt"] ?? rec.quote["validTill"]), reference: String(rec.quote["quoteId"]) });
      application["actionRequired"] = actions;
    }
    return this.answer(
      "application_resume",
      { application, nextAction: requote ? "quote_request" : (next[state] ?? "application_read"), quoteStillValid },
      { applicationId: id, quoteId: rec.application["quoteId"] as string, applicationVersion: rec.application["version"] as number },
    );
  }

  /** kyc_status_read (SYNC): the investor's standing with this issuer, from its own records (P-10). */
  kycStatus(msg: InboundMessage): InboundOutcome {
    if (msg.params["issuerSubscriberId"] !== this.opts.identity.subscriberId) {
      return { kind: "nack", code: "FD-PROTOCOL-9107", message: `the path names issuer ${String(msg.params["issuerSubscriberId"])}; this is ${this.opts.identity.subscriberId}` };
    }
    const m = msg.body!["message"] as JsonObject;
    const refused = this.consentRefusal(msg, String(m["consentId"] ?? ""), ["KYC", "ELIGIBILITY_CHECK"]);
    if (refused) return { kind: "nack", code: refused.code, message: refused.message, ...(refused.fieldPath ? { fieldPath: refused.fieldPath } : {}) };
    const held = panList(m["identifiers"]).some((p) => this.knownPans.has(p));
    const caps = this.scheme["capabilities"] as JsonObject;
    const standing: JsonObject = held
      ? { issuerSubscriberId: this.opts.identity.subscriberId, kycRecord: "HELD", status: "COMPLETED", method: "ISSUER_HOSTED", reKycDue: false, vkycSequencing: caps["vkycSequencing"] as string, prefillAvailable: true, determinedAt: istTimestamp(this.now()) }
      : { issuerSubscriberId: this.opts.identity.subscriberId, kycRecord: "NOT_HELD", vkycSequencing: caps["vkycSequencing"] as string, prefillAvailable: false, determinedAt: istTimestamp(this.now()) };
    return this.answer("kyc_status_read", { kycStanding: standing }, {});
  }

  /** payment_read (SYNC GET): the instruction as the issuer holds it, and every refund raised against the application. */
  paymentRead(msg: InboundMessage): InboundOutcome {
    const id = msg.params["applicationId"] ?? "";
    const rec = this.apps.get(id);
    if (!rec) return this.unknown("application", id);
    const foreign = this.notHolder(msg, rec.holder, `application ${id}`);
    if (foreign) return foreign;
    if (!rec.paymentInstruction) return this.unknown("payment instruction on application", id);
    const pi = clone<JsonObject>(rec.paymentInstruction);
    if (["FUNDED", "BOOKED"].includes(String(rec.application["state"]))) pi["state"] = "REALISED";
    return this.answer("payment_read", { paymentInstruction: pi, refunds: clone(rec.refunds) }, { applicationId: id, applicationVersion: rec.application["version"] as number });
  }

  /** portfolio_query (SYNC): the caller's deposits here, for the PANs named, under a SERVICING consent. */
  portfolio(msg: InboundMessage): InboundOutcome {
    const m = msg.body!["message"] as JsonObject;
    const refused = this.consentRefusal(msg, String(m["consentId"] ?? ""), ["SERVICING"]);
    if (refused) return { kind: "nack", code: refused.code, message: refused.message, ...(refused.fieldPath ? { fieldPath: refused.fieldPath } : {}) };
    const pans = new Set(panList(m["identifiers"]));
    const states = Array.isArray(m["states"]) ? (m["states"] as string[]) : undefined;
    const all = [...this.deposits.values()].filter((d) => (d.holder === undefined || d.holder === msg.signer.subscriberId) && d.pans.some((p) => pans.has(p)) && (!states || states.includes(String(d.deposit["state"]))));
    const page = isObj(m["page"]) ? (m["page"] as JsonObject) : {};
    const size = Number(page["pageSize"] ?? 25);
    const number = Number(page["pageNumber"] ?? 1);
    const deposits = all.slice((number - 1) * size, number * size).map((d) => clone<JsonObject>(d.deposit));
    return this.answer("portfolio_query", { deposits, totalCount: all.length }, {});
  }

  private heldDeposit(msg: InboundMessage): { rec: DepositRecord } | { refuse: InboundOutcome } {
    const id = msg.params["depositId"] ?? "";
    const rec = this.deposits.get(id);
    if (!rec) return { refuse: this.unknown("deposit", id) };
    const foreign = this.notHolder(msg, rec.holder, `deposit ${id}`);
    return foreign ? { refuse: foreign } : { rec };
  }

  /** deposit_events_read (SYNC GET): the events this issuer emitted on the deposit, oldest first. */
  events(msg: InboundMessage): InboundOutcome {
    const h = this.heldDeposit(msg);
    if ("refuse" in h) return h.refuse;
    const since = msg.query["since"] ? Date.parse(msg.query["since"]) : undefined;
    const types = msg.query["eventTypes"] ? msg.query["eventTypes"].split(",") : undefined;
    const now = this.now().getTime();
    const events = h.rec.events.filter((e) => Date.parse(String(e["emittedAt"] ?? e["eventDate"])) <= now && (since === undefined || Date.parse(String(e["emittedAt"] ?? e["eventDate"])) >= since) && (!types || types.includes(String(e["eventType"]))));
    return this.answer("deposit_events_read", { events: clone(events) }, { depositId: h.rec.deposit["depositId"] as string });
  }

  documentList(msg: InboundMessage): InboundOutcome {
    const h = this.heldDeposit(msg);
    if ("refuse" in h) return h.refuse;
    const type = msg.query["type"];
    const fy = msg.query["financialYear"];
    const now = this.now().getTime();
    const docs = h.rec.documents.filter((d) => Date.parse(String(d["issuedAt"])) <= now && (!type || d["type"] === type) && (!fy || String(d["name"] ?? "").includes(fy) || d["financialYear"] === fy));
    return this.answer("document_list", { documents: clone(docs) }, { depositId: h.rec.deposit["depositId"] as string });
  }

  documentRead(msg: InboundMessage): InboundOutcome {
    const id = msg.params["documentId"] ?? "";
    for (const rec of this.deposits.values()) {
      const doc = rec.documents.find((d) => d["documentId"] === id && Date.parse(String(d["issuedAt"])) <= this.now().getTime());
      if (!doc) continue;
      const foreign = this.notHolder(msg, rec.holder, `document ${id}`);
      if (foreign) return foreign;
      return this.answer("document_read", { document: clone(doc) }, { depositId: rec.deposit["depositId"] as string });
    }
    return this.unknown("document", id);
  }

  /** servicing_request_create (ASYNC): acknowledged and held (P-12). */
  servicingCreate(msg: InboundMessage): InboundOutcome {
    const h = this.heldDeposit(msg);
    if ("refuse" in h) return h.refuse;
    const depositId = String(h.rec.deposit["depositId"]);
    const req = clone<JsonObject>((msg.body!["message"] as JsonObject)["servicingRequest"]);
    const id = String(req["servicingRequestId"]);
    const held = this.servicing.get(id);
    if (held && held.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `servicing request ${id} is held through another investor app` };
    if (req["depositId"] !== depositId) return { kind: "nack", code: "FD-PROTOCOL-0012", message: `the request names deposit ${String(req["depositId"])}, but the path names ${depositId}`, fieldPath: "/message/servicingRequest/depositId" };
    const corr = { depositId, servicingRequestId: id };
    const withdrawal = ["PREMATURE_FULL_WITHDRAWAL", "PARTIAL_WITHDRAWAL"];
    if (withdrawal.includes(String(req["requestType"]))) {
      const inFlight = [...this.servicing.values()].find((x) => x.depositId === depositId && x.request["servicingRequestId"] !== id && withdrawal.includes(String(x.request["requestType"])) && !["COMPLETED", "REJECTED", "CANCELLED"].includes(String(x.request["state"])));
      if (inFlight) {
        const rejected = { ...req, state: "REJECTED", resolvedAt: istTimestamp(this.now()), rejection: this.error({ code: "FD-SERVICING-0004", message: `${String(inFlight.request["servicingRequestId"])}, a withdrawal on this deposit, is still in progress`, reference: String(inFlight.request["servicingRequestId"]) }) };
        return this.reply(msg, { servicingRequest: rejected }, corr);
      }
    }
    const now = istTimestamp(this.now());
    const acknowledged: JsonObject = { ...req, state: "ACKNOWLEDGED", obligedParty: "N-02 DEPOSIT_ISSUER", acknowledgedAt: now };
    this.servicing.set(id, { request: acknowledged, depositId, ...(h.rec.holder ? { holder: h.rec.holder } : { holder: msg.signer.subscriberId }) });
    return this.reply(msg, { servicingRequest: clone(acknowledged) }, corr);
  }

  servicingRead(msg: InboundMessage): InboundOutcome {
    const id = msg.params["servicingRequestId"] ?? "";
    const rec = this.servicing.get(id);
    if (!rec) return this.unknown("servicing request", id);
    const foreign = this.notHolder(msg, rec.holder, `servicing request ${id}`);
    if (foreign) return foreign;
    return this.answer("servicing_request_read", { servicingRequest: clone(rec.request) }, { depositId: rec.depositId, servicingRequestId: id });
  }

  /** Whether the caller holds the grievance's subject. */
  private subjectHeld(msg: InboundMessage, type: string, ref: string): boolean {
    const me = msg.signer.subscriberId;
    if (type === "APPLICATION") return this.apps.get(ref)?.holder === me;
    if (type === "DEPOSIT") {
      const d = this.deposits.get(ref);
      return d !== undefined && (d.holder === undefined || d.holder === me);
    }
    if (type === "SERVICING_REQUEST") {
      const r = this.servicing.get(ref);
      return r !== undefined && (r.holder === undefined || r.holder === me);
    }
    return false;
  }

  grievanceRaise(msg: InboundMessage): InboundOutcome {
    const g = clone<JsonObject>((msg.body!["message"] as JsonObject)["grievance"]);
    const id = String(g["grievanceId"]);
    if (g["raisedAgainst"] !== this.opts.identity.subscriberId) {
      return { kind: "nack", code: "FD-PROTOCOL-9107", message: `the grievance is raised against ${String(g["raisedAgainst"])}, not this issuer`, fieldPath: "/message/grievance/raisedAgainst" };
    }
    if (!this.subjectHeld(msg, String(g["subjectType"]), String(g["subjectRef"]))) return this.unknown(String(g["subjectType"]).toLowerCase().replace("_", " "), String(g["subjectRef"]), "/message/grievance/subjectRef");
    const held = this.grievances.get(id);
    if (held && held.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `grievance ${id} was raised by another investor app` };
    const acknowledged: JsonObject = { ...g, state: "ACKNOWLEDGED", obligedParty: "N-02 DEPOSIT_ISSUER" };
    this.grievances.set(id, { grievance: acknowledged, holder: msg.signer.subscriberId });
    return this.reply(msg, { grievance: clone(acknowledged) }, { grievanceId: id });
  }

  grievanceRead(msg: InboundMessage): InboundOutcome {
    const id = msg.params["grievanceId"] ?? "";
    const rec = this.grievances.get(id);
    if (!rec) return this.unknown("grievance", id);
    if (rec.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `grievance ${id} was raised by another investor app` };
    return this.answer("grievance_read", { grievance: clone(rec.grievance) }, { grievanceId: id });
  }

  grievanceUpdate(msg: InboundMessage): InboundOutcome {
    const id = msg.params["grievanceId"] ?? "";
    const rec = this.grievances.get(id);
    if (!rec) return this.unknown("grievance", id);
    if (rec.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `grievance ${id} was raised by another investor app` };
    rec.grievance["state"] = String((msg.body!["message"] as JsonObject)["state"]);
    return this.reply(msg, { grievance: clone(rec.grievance) }, { grievanceId: id });
  }

  // ── the index (P-11) ───────────────────────────────────────────────────────────────────

  /** The index's answers: this issuer's own scheme, rate card and capability profile, and a discovery over them. */
  index(msg: InboundMessage): InboundOutcome {
    const corr = {};
    switch (msg.route.action) {
      case "discovery_scheme_read":
        return msg.params["schemeId"] === this.scheme["schemeId"] ? this.answer("discovery_scheme_read", { scheme: clone(this.scheme) }, corr) : this.unknown("scheme", msg.params["schemeId"] ?? "");
      case "discovery_ratecard_read":
        return msg.params["rateCardId"] === this.rateCard["rateCardId"] ? this.answer("discovery_ratecard_read", { rateCard: clone(this.rateCard) }, corr) : this.unknown("rate card", msg.params["rateCardId"] ?? "");
      case "discovery_capability_read":
        return msg.params["subscriberId"] === this.opts.identity.subscriberId ? this.answer("discovery_capability_read", { participant: this.participant() }, corr) : this.unknown("capability profile for", msg.params["subscriberId"] ?? "");
      default:
        return this.answer("discovery_schemes_query", this.discovery((msg.body?.["message"] as JsonObject | undefined) ?? {}), corr);
    }
  }

  /** This issuer as the index publishes it: its declared groups and the scheme's capabilities. */
  participant(): JsonObject {
    const caps = this.scheme["capabilities"] as JsonObject;
    return {
      subscriberId: this.opts.identity.subscriberId,
      role: "DEPOSIT_ISSUER",
      legalName: ISSUER_NAME,
      regulatoryLicence: { regulator: "RBI", licenceType: ISSUER_LICENCE },
      actionGroups: ["BOOKING", "SERVICING", "DOCUMENTS", "GRIEVANCE"],
      capabilities: {
        supportedProductClasses: [this.scheme["productClass"] as string],
        entityClassesAccepted: clone(caps["entityClassesAccepted"]),
        kycMethodsAccepted: clone(caps["kycMethodsAccepted"]),
        paymentModesAccepted: clone(caps["paymentModesAccepted"]),
        servicingActionsSupported: clone(caps["servicingActionsSupported"]),
        etbCheckSupported: caps["etbCheckSupported"] as boolean,
      },
      declarationVersion: "1",
      declarationEffectiveFrom: String(this.scheme["effectiveFrom"]),
    };
  }

  /** discovery_schemes_query over this issuer's rate card: every bucket the filters admit, sorted and paged. */
  discovery(m: JsonObject): JsonObject {
    const f = isObj(m["filters"]) ? (m["filters"] as JsonObject) : {};
    const ref = this.today();
    const days = (t: unknown) => daysBetween(ref, addTenure(ref, tenureOf(t).duration, tenureOf(t).unit));
    const insurance = this.scheme["depositInsurance"] as JsonObject;
    const partialAllowed = isObj(this.scheme["partialWithdrawal"]) && (this.scheme["partialWithdrawal"] as JsonObject)["allowed"] === true;
    const ok = (b: Bucket) => {
      const lo = days(b.tenureFrom);
      const hi = days(b.tenureTo);
      if (f["tenureFrom"] !== undefined && hi < days(f["tenureFrom"])) return false;
      if (f["tenureTo"] !== undefined && lo > days(f["tenureTo"])) return false;
      if (f["amount"] !== undefined) {
        const a = amountOf(f["amount"]);
        if (a.cmp(amountOf(b.amountSlabFrom)) < 0 || a.cmp(amountOf(b.amountSlabTo)) > 0) return false;
      }
      if (f["minimumInterestRate"] !== undefined && rateOf(b.interestRate).cmp(rateOf(f["minimumInterestRate"])) < 0) return false;
      if (f["customerCategory"] !== undefined && b.customerCategory !== f["customerCategory"]) return false;
      if (f["payoutFrequency"] !== undefined && b.payoutFrequency !== f["payoutFrequency"]) return false;
      if (f["productClass"] !== undefined && this.scheme["productClass"] !== f["productClass"]) return false;
      if (Array.isArray(f["issuerSubscriberIds"]) && !(f["issuerSubscriberIds"] as string[]).includes(this.opts.identity.subscriberId)) return false;
      if (Array.isArray(f["issuerLicenceTypes"]) && !(f["issuerLicenceTypes"] as string[]).includes(ISSUER_LICENCE)) return false;
      if (f["insuredOnly"] === true && insurance["covered"] !== true) return false;
      if ((f["callableOnly"] ?? true) === true && (b as unknown as JsonObject)["callable"] !== true) return false;
      if (typeof f["partialWithdrawalAllowed"] === "boolean" && f["partialWithdrawalAllowed"] !== partialAllowed) return false;
      return true;
    };
    const results = (this.rateCard["buckets"] as unknown as Bucket[]).filter(ok).map((b) => ({
      issuerSubscriberId: this.opts.identity.subscriberId,
      issuerName: ISSUER_NAME,
      issuerLicenceType: ISSUER_LICENCE,
      schemeId: this.scheme["schemeId"] as string,
      schemeName: this.scheme["name"] as string,
      schemeVersion: String(this.scheme["version"]),
      bucket: clone<JsonObject>(b),
      rateCardId: this.rateCard["rateCardId"] as string,
      rateCardEffectiveFrom: this.rateCard["effectiveFrom"] as string,
      depositInsurance: clone<JsonObject>(insurance),
      partialWithdrawalAllowed: partialAllowed,
      indicative: true,
    }));
    const sort = String(m["sort"] ?? "EFFECTIVE_YIELD_DESC");
    const yieldOf = (r: { bucket: JsonObject }) => rateOf(r.bucket["effectiveYield"]);
    const rate = (r: { bucket: JsonObject }) => rateOf(r.bucket["interestRate"]);
    results.sort((a, b) =>
      sort === "INTEREST_RATE_DESC" ? rate(b).cmp(rate(a)) : sort === "TENURE_ASC" ? days(a.bucket["tenureFrom"]) - days(b.bucket["tenureFrom"]) : sort === "ISSUER_NAME_ASC" ? 0 : yieldOf(b).cmp(yieldOf(a)),
    );
    const page = isObj(m["page"]) ? (m["page"] as JsonObject) : {};
    const size = Number(page["pageSize"] ?? 25);
    const number = Number(page["pageNumber"] ?? 1);
    return { results: results.slice((number - 1) * size, number * size), totalCount: results.length, indexAsOf: istTimestamp(this.now()) };
  }

  // ── dispatch ───────────────────────────────────────────────────────────────────────────

  /**
   * The issuer's answer to every operation it receives. Never undefined: an operation on an object
   * the issuer does not hold is refused (P-6), so nothing falls through to an invented answer.
   */
  handle(msg: InboundMessage): InboundOutcome {
    const out = this.dispatch(msg);
    if (!out) throw new Error(`the issuer model has no answer for ${msg.route.action}`);
    return out;
  }

  private dispatch(msg: InboundMessage): InboundOutcome | undefined {
    if (msg.receiver.role === "INDEX") return this.index(msg);
    switch (msg.route.action) {
      case "quote_request":
        return this.quote(msg);
      case "quote_read":
        return this.quoteRead(msg);
      case "consent_grant":
        return this.consentGrant(msg);
      case "consent_withdraw":
        return this.consentWithdraw(msg);
      case "application_create":
        return this.create(msg);
      case "application_read":
        return this.read(msg);
      case "application_resume":
        return this.resume(msg);
      case "kyc_status_read":
        return this.kycStatus(msg);
      case "payment_read":
        return this.paymentRead(msg);
      case "portfolio_query":
        return this.portfolio(msg);
      case "deposit_read":
        return this.depositRead(msg);
      case "deposit_accrual_read":
        return this.accrual(msg);
      case "deposit_events_read":
        return this.events(msg);
      case "servicing_request_create":
        return this.servicingCreate(msg);
      case "servicing_request_read":
        return this.servicingRead(msg);
      case "servicing_request_preview":
        return this.preview(msg);
      case "document_list":
        return this.documentList(msg);
      case "document_read":
        return this.documentRead(msg);
      case "grievance_raise":
        return this.grievanceRaise(msg);
      case "grievance_read":
        return this.grievanceRead(msg);
      case "grievance_update":
        return this.grievanceUpdate(msg);
      default:
        return msg.route.versionGuard ? this.guarded(msg) : undefined;
    }
  }
}

function maskOf(value: string): string {
  return value.length <= 4 ? "X".repeat(value.length) : "X".repeat(value.length - 4) + value.slice(-4);
}

function maskAccount(a: JsonObject): JsonObject {
  const out = clone<JsonObject>(a);
  if (typeof out["accountNumber"] === "string") out["maskedAccountNumber"] = maskOf(out["accountNumber"] as string);
  delete out["accountNumber"];
  if (typeof out["vpa"] === "string") {
    const vpa = out["vpa"] as string;
    out["maskedAccountNumber"] = maskOf(vpa.split("@")[0] ?? vpa);
  }
  return out;
}

/** PrematureWithdrawalTerms (JSON) → the engine's: `bands`, or the single-band shorthand. */
export function withdrawalTermsOf(t: JsonObject): WithdrawalTerms {
  const penalty = (p: unknown) => (p === undefined ? undefined : isObj(p) && "value" in p ? Ratio.decimal(String(p["value"])) : isObj(p) ? Ratio.decimal(String(p["amount"])) : undefined);
  const bands = Array.isArray(t["bands"])
    ? (t["bands"] as JsonObject[]).map((b) => ({
        holdingFrom: tenureOf(b["holdingFrom"]),
        ...(b["holdingTo"] ? { holdingTo: tenureOf(b["holdingTo"]) } : {}),
        rateApplicable: b["rateApplicable"] as "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY",
        penaltyBasis: b["penaltyBasis"] as "RATE_REDUCTION",
        ...(penalty(b["penaltyValue"]) ? { penaltyValue: penalty(b["penaltyValue"])! } : {}),
      }))
    : [
        {
          holdingFrom: { duration: 0, unit: "DAY" as const },
          rateApplicable: (t["rateApplicable"] as "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY") ?? "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY",
          penaltyBasis: (t["penaltyBasis"] as "RATE_REDUCTION") ?? "NONE",
          ...(penalty(t["penaltyValue"]) ? { penaltyValue: penalty(t["penaltyValue"])! } : {}),
        },
      ];
  return {
    allowed: t["allowed"] === true,
    ...(t["minimumHoldingPeriod"] ? { minimumHoldingPeriod: tenureOf(t["minimumHoldingPeriod"]) } : {}),
    ...(t["noInterestBefore"] ? { noInterestBefore: tenureOf(t["noInterestBefore"]) } : {}),
    bands,
  };
}

function bandJson(terms: JsonObject, band: { holdingFrom: { duration: number; unit: string } }): JsonObject | undefined {
  const list = Array.isArray(terms["bands"]) ? (terms["bands"] as JsonObject[]) : [];
  return clone<JsonObject>(list.find((b) => sameJson(tenureOf(b["holdingFrom"]), band.holdingFrom)) ?? list[0]);
}

function partialTermsOf(t: JsonObject | undefined) {
  if (!t) return { allowed: false };
  const max = isObj(t["maximumWithdrawal"]) ? (t["maximumWithdrawal"] as JsonObject) : {};
  const per = isObj(t["maxWithdrawals"]) ? (t["maxWithdrawals"] as JsonObject) : {};
  return {
    allowed: t["allowed"] === true,
    ...(t["minimumWithdrawal"] ? { minimumWithdrawal: amountOf(t["minimumWithdrawal"]) } : {}),
    ...(max["amount"] ? { maximumAmount: amountOf(max["amount"]) } : {}),
    ...(typeof max["percentOfPrincipal"] === "number" ? { maximumPercentOfPrincipal: Ratio.decimal(String(max["percentOfPrincipal"])) } : {}),
    ...(t["multiples"] ? { multiples: amountOf(t["multiples"]) } : {}),
    ...(t["minimumRemainingBalance"] ? { minimumRemainingBalance: amountOf(t["minimumRemainingBalance"]) } : {}),
    ...(typeof per["perDeposit"] === "number" ? { maxPerDeposit: per["perDeposit"] as number } : {}),
    ...(t["minimumHoldingPeriod"] ? { minimumHoldingPeriod: tenureOf(t["minimumHoldingPeriod"]) } : {}),
    ...(Array.isArray(t["payoutFrequenciesEligible"]) ? { payoutFrequenciesEligible: (t["payoutFrequenciesEligible"] as string[]).slice() } : {}),
  };
}

function lowestRate(card: JsonObject, category: string, payout: string): Ratio | undefined {
  let low: Ratio | undefined;
  for (const b of card["buckets"] as unknown as Bucket[]) {
    if (b.customerCategory !== category || b.payoutFrequency !== payout) continue;
    const r = rateOf(b.interestRate);
    if (!low || r.cmp(low) < 0) low = r;
  }
  return low;
}

/** The playground issuer's name and licence, as the index lists it. */
export const ISSUER_NAME = "FD Workbench Issuer (playground)";
const ISSUER_LICENCE = "SCB";

/** The PANs among Identifier values (as submitted; a masked value is never a PAN). */
function panList(identifiers: unknown): string[] {
  return Array.isArray(identifiers) ? (identifiers as JsonObject[]).filter((i) => i["type"] === "PAN" && typeof i["value"] === "string").map((i) => String(i["value"])) : [];
}

/** The worked journey holder's PAN, from the spec's own party_submit example (P-10). */
function workedJourneyPan(t: Templates["templates"]): string | undefined {
  const parties = (((t["party_submit"]?.request?.body as JsonObject | undefined)?.["message"] as JsonObject | undefined)?.["parties"] as JsonObject[] | undefined) ?? [];
  return parties.flatMap((p) => panList(p["identifiers"]))[0];
}

export type { Err as IssuerError };
