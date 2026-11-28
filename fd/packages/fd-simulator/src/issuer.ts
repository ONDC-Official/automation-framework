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
 *   P-6 An application the playground does not know (made before a restart) is answered from the
 *       templates, as in phase 3, rather than refused.
 *   P-7 A preview is valid for 30 minutes.
 *   P-8 An application and its deposit are held by the investor app that signed the
 *       application_create; a read or action on them signed by anyone else is refused with
 *       FD-PARTICIPANT-9102. The worked journey's pre-loaded deposit has no holder, so any
 *       investor app may read and preview it.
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
}

interface DepositRecord {
  deposit: JsonObject;
  /** The investor app that holds it; absent for the pre-loaded worked deposit (P-8). */
  holder?: string;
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
}

type Err = { code: string; message: string; fieldPath?: string; reference?: string };

export class IssuerModel {
  private readonly opts: IssuerOptions;
  readonly scheme: JsonObject;
  readonly rateCard: JsonObject;
  private readonly quotes = new Map<string, { quote: JsonObject; valueDate: CivilDate }>();
  private readonly apps = new Map<string, AppRecord>();
  private readonly deposits = new Map<string, DepositRecord>();
  private readonly previews = new Map<string, JsonObject>();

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
    this.deposits.set(String(seeded["depositId"]), { deposit: seeded, category: "SENIOR_CITIZEN", partialWithdrawals: 0 });
  }

  private now(): Date {
    return this.opts.now ? this.opts.now() : new Date();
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
    this.quotes.set(String(quote["quoteId"]), { quote, valueDate });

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
    };
    delete application["nomination"];
    delete application["noNomineeDeclaration"];
    const rec: AppRecord = { application, holder: msg.signer.subscriberId, quote: q.quote, investor: { subscriberId: String(ctx["bap_id"]), uri: String(ctx["bap_uri"]) }, transactionId: String(ctx["transaction_id"]), parties: new Map() };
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
    if (!rec) return undefined; // P-6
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
        const plans = [this.callback(msg, cb, app, undefined, { paymentInstruction: clone(pi) }), ...this.realiseAndBook(rec)];
        return { kind: "async", followUps: plans };
      }
      case "party_submit": {
        const parties = (m["parties"] as JsonObject[]) ?? [];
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
        this.advance(rec, (a) => {
          a["state"] = rec.paymentInstruction ? "REFUND_PENDING" : "CANCELLED";
          a["obligedParty"] = "N-02 DEPOSIT_ISSUER";
        });
        return { kind: "async", followUps: [this.callback(msg, cb, app)] };
      }
      default: {
        // eligibility_check, kyc_initiate, kyc_assertion_submit, account_link, payment_report:
        // accepted, and the version moves on — an accepted submission is a change.
        this.advance(rec, (a) => {
          if (action === "account_link" && isObj(m["account"])) a["fundingAccount"] = maskAccount(m["account"] as JsonObject);
        });
        return { kind: "async", followUps: [this.callback(msg, cb, app)] };
      }
    }
  }

  /** P-4: realise the payment, then book the deposit, as webhooks to the investor app. */
  private realiseAndBook(rec: AppRecord): OutboundPlan[] {
    const app = rec.application;
    const t = this.opts.templates.templates;
    const delay = this.opts.realisationDelayMs ?? 1000;
    const webhook = (action: string, body: JsonObject, delayMs: number): OutboundPlan => {
      (body["context"] as JsonObject)["transaction_id"] = rec.transactionId;
      return { action, toUri: rec.investor.uri, toSubscriberId: rec.investor.subscriberId, body, delayMs };
    };

    // Realisation.
    const pi = clone<JsonObject>(rec.paymentInstruction!);
    pi["state"] = "REALISED";
    pi["realisedAt"] = istTimestamp(new Date(this.now().getTime() + delay));
    this.advance(rec, (a) => {
      a["state"] = "FUNDED";
      a["obligedParty"] = "N-02 DEPOSIT_ISSUER";
    });
    const status = personalize(t["on_payment_status"]!.request!.body, { ids: {}, advanceVersion: false });
    const sm = status["message"] as JsonObject;
    sm["application"] = clone(app);
    sm["paymentInstruction"] = pi;
    delete sm["error"];
    delete sm["reconciliation"];
    (status["fdEnvelope"] as JsonObject)["correlation"] = { applicationId: app["applicationId"] as string, quoteId: app["quoteId"] as string, applicationVersion: app["version"] as number };

    // Booking.
    const deposit = this.book(rec);
    this.advance(rec, (a) => {
      a["state"] = "BOOKED";
      a["depositId"] = deposit["depositId"] as string;
      delete a["obligedParty"];
      delete a["slaDeadline"];
    });
    const booked = personalize(t["on_deposit_booked"]!.request!.body, { ids: {}, advanceVersion: false });
    const bm = booked["message"] as JsonObject;
    bm["application"] = clone(app);
    bm["deposit"] = deposit;
    bm["nomineeAcknowledgement"] = this.acknowledgement(rec);
    delete bm["receipt"];
    (booked["fdEnvelope"] as JsonObject)["correlation"] = {
      applicationId: app["applicationId"] as string,
      quoteId: app["quoteId"] as string,
      depositId: deposit["depositId"] as string,
      applicationVersion: app["version"] as number,
    };
    return [webhook("on_payment_status", status, delay), webhook("on_deposit_booked", booked, delay + 300)];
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
    this.deposits.set(depositId, { deposit, holder: rec.holder, category: String(q["customerCategory"]), partialWithdrawals: 0 });
    return deposit;
  }

  /** application_read (SYNC GET): the ledger's application. */
  read(msg: InboundMessage): InboundOutcome | undefined {
    const rec = this.apps.get(msg.params["applicationId"] ?? "");
    if (!rec) return undefined; // P-6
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
    if (!rec) return undefined;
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
    if (!rec) return undefined;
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
    if (!rec) return undefined;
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

  // ── dispatch ───────────────────────────────────────────────────────────────────────────

  /** The computed answer for this message, or undefined to fall back to the templates. */
  handle(msg: InboundMessage): InboundOutcome | undefined {
    switch (msg.route.action) {
      case "quote_request":
        return this.quote(msg);
      case "application_create":
        return this.create(msg);
      case "application_read":
        return this.read(msg);
      case "deposit_read":
        return this.depositRead(msg);
      case "deposit_accrual_read":
        return this.accrual(msg);
      case "servicing_request_preview":
        return this.preview(msg);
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

export type { Err as IssuerError };
