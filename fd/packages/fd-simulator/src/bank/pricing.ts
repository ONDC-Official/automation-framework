/** Pricing: rates from the rate card, the scheme basis, and priced, sealed, signed quotes (P-1, P-2, P-5). */
import { randomUUID } from "node:crypto";
import type { InboundMessage, InboundOutcome, JsonObject } from "@ondc-fd/fd-edge";
import type { Basis, CivilDate, CompoundingFrequency, DayCountConvention, PayoutFrequency, RoundingRule } from "@ondc-fd/fd-engine";
import { accrue, addDays, addTenure, daysBetween, effectiveYield, formatDate, Ratio, termsDigest } from "@ondc-fd/fd-engine";
import { istTimestamp, signBytes } from "@ondc-fd/fd-wire";
import { personalize } from "../personalize.ts";
import { amountOf, clone, money, rateJson, rateOf, sameJson, tenureOf } from "./support.ts";
import type { Bucket } from "./support.ts";
import type { BankState } from "./state.ts";
import type { BankModules } from "./modules.ts";

export class Pricing {
  readonly s: BankState;
  readonly m: BankModules;
  constructor(s: BankState, m: BankModules) {
    this.s = s;
    this.m = m;
  }

  schemeBasis(principal: Ratio, rate: Ratio, valueDate: CivilDate, payout: PayoutFrequency): Basis {
    const c = this.s.scheme["compounding"] as JsonObject;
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
    for (const b of this.s.rateCard["buckets"] as unknown as Bucket[]) {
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
    if (m["schemeId"] !== this.s.scheme["schemeId"]) {
      return { kind: "nack", code: "FD-PRODUCT-9003", message: `this issuer offers ${String(this.s.scheme["schemeId"])}, not ${String(m["schemeId"])}`, fieldPath: "/message/schemeId" };
    }
    const principal = amountOf(terms["principal"]);
    const bounds = this.s.scheme["amountBounds"] as JsonObject;
    const min = amountOf(bounds["min"]);
    const max = bounds["max"] ? amountOf(bounds["max"]) : undefined;
    const multiples = bounds["multiples"] ? amountOf(bounds["multiples"]) : undefined;
    if (principal.cmp(min) < 0 || (max && principal.cmp(max) > 0) || (multiples && principal.div(multiples).den !== 1n)) {
      return { kind: "nack", code: "FD-PRODUCT-9001", message: `the principal is outside the scheme's bounds (min ${min.toFixed(2)}${max ? `, max ${max.toFixed(2)}` : ""}${multiples ? `, in multiples of ${multiples.toFixed(2)}` : ""})`, fieldPath: "/message/depositTerms/principal/amount" };
    }
    const tenure = tenureOf(terms["tenure"]);
    if (!(this.s.scheme["tenureOptions"] as JsonObject[]).some((t) => sameJson(tenureOf(t), tenure))) {
      return { kind: "nack", code: "FD-PRODUCT-9002", message: `the scheme offers no ${tenure.duration} ${tenure.unit} tenure`, fieldPath: "/message/depositTerms/tenure" };
    }
    const payout = String(terms["payoutFrequency"]) as PayoutFrequency;
    if (!(this.s.scheme["payoutFrequencies"] as string[]).includes(payout)) {
      return { kind: "nack", code: "FD-PRODUCT-9002", message: `the scheme does not pay ${payout}`, fieldPath: "/message/depositTerms/payoutFrequency" };
    }
    const category = typeof m["customerCategory"] === "string" ? (m["customerCategory"] as string) : "GENERAL";
    const valueDate = addDays(this.s.today(), 1); // P-1
    const maturity = addTenure(valueDate, tenure.duration, tenure.unit);
    const rate = this.cardRate(category, payout, principal, valueDate, daysBetween(valueDate, maturity));
    if (!rate) return { kind: "nack", code: "FD-PRODUCT-9002", message: `no rate bucket prices ${category} ${payout} for ${tenure.duration} ${tenure.unit}`, fieldPath: "/message/depositTerms/tenure" };

    const basis = this.schemeBasis(principal, rate, valueDate, payout);
    const acc = accrue(basis, maturity);
    const now = this.s.now();
    const quote: JsonObject = {
      quoteId: `QT-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
      issuerSubscriberId: this.s.opts.identity.subscriberId,
      schemeId: String(this.s.scheme["schemeId"]),
      rateCardId: String(this.s.rateCard["rateCardId"]),
      requestedAmount: money(principal),
      tenure,
      payoutFrequency: payout,
      customerCategory: category,
      interestRate: rateJson(rate),
      effectiveYield: { value: effectiveYield(rate, basis.frequency, payout).toFixed(2), basis: "PER_ANNUM" },
      projectedMaturityDate: formatDate(maturity),
      projectedMaturityAmount: money(acc.balance),
      interestScheduleProjection: payout === "CUMULATIVE" ? [] : acc.lines.map((l) => ({ dueDate: formatDate(l.end), grossInterest: money(l.interest) })),
      prematureWithdrawalTerms: clone(this.s.scheme["prematureWithdrawal"]),
      ...(this.s.scheme["partialWithdrawal"] ? { partialWithdrawalTerms: clone(this.s.scheme["partialWithdrawal"]) } : {}),
      validFrom: istTimestamp(now),
      validTill: istTimestamp(new Date(now.getTime() + 45 * 60_000)), // P-2
      bindingConditions: ["FUNDS_REALISED_WITHIN_VALIDITY", "CUSTOMER_CATEGORY_ELIGIBILITY_CONFIRMED", "ENTITY_CLASS_ACCEPTED"],
      ...(typeof m["previousQuoteId"] === "string" ? { previousQuoteId: m["previousQuoteId"] } : {}),
    };
    const digest = termsDigest(quote);
    quote["termsDigest"] = digest;
    quote["signature"] = signBytes(Buffer.from(digest.value, "base64"), this.s.opts.identity.privateKey); // P-5
    quote["signatureKeyId"] = `${this.s.opts.identity.subscriberId}|${this.s.opts.identity.uniqueKeyId}|ed25519`;
    this.s.quotes.set(String(quote["quoteId"]), { quote, valueDate, holder: msg.signer.subscriberId });
    if (typeof m["previousQuoteId"] === "string") this.m.applications.rebind(msg, String(m["previousQuoteId"]), quote);

    const body = personalize(this.s.opts.templates.templates["quote_request"]!.response!.body, { ids: {}, advanceVersion: false });
    (body["message"] as JsonObject)["quote"] = quote;
    (body["fdEnvelope"] as JsonObject)["correlation"] = { quoteId: quote["quoteId"] as string };
    return { kind: "sync", body };
  }
}
