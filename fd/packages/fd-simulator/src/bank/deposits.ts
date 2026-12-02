/** Deposits: reads, accrued interest and withdrawal previews, computed by the engine (P-7). */
import { randomUUID } from "node:crypto";
import type { InboundMessage, InboundOutcome, JsonObject } from "@ondc-fd/fd-edge";
import type { Basis, CivilDate, CompoundingFrequency, DayCountConvention, PayoutFrequency, RoundingRule } from "@ondc-fd/fd-engine";
import { accrue, checkFull, checkPartial, daysBetween, formatDate, interestPaidBy, parseDate, Ratio, remainder, selectBand, withdrawalFigures } from "@ondc-fd/fd-engine";
import { istTimestamp } from "@ondc-fd/fd-wire";
import { personalize } from "../personalize.ts";
import { amountOf, bandJson, clone, lowestRate, money, partialTermsOf, rateJson, rateOf, tenureOf, withdrawalTermsOf } from "./support.ts";
import type { BankState } from "./state.ts";
import type { BankModules } from "./modules.ts";

export class Deposits {
  readonly s: BankState;
  readonly m: BankModules;
  constructor(s: BankState, m: BankModules) {
    this.s = s;
    this.m = m;
  }

  depositBasis(d: JsonObject): Basis {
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
    const rec = this.s.deposits.get(msg.params["depositId"] ?? "");
    if (!rec) return this.s.unknown("deposit", msg.params["depositId"] ?? "");
    const foreign = this.s.notHolder(msg, rec.holder, `deposit ${String(rec.deposit["depositId"])}`);
    if (foreign) return foreign;
    const body = personalize(this.s.opts.templates.templates["deposit_read"]!.response!.body, { ids: {}, advanceVersion: false });
    (body["message"] as JsonObject)["deposit"] = clone(rec.deposit);
    (body["fdEnvelope"] as JsonObject)["correlation"] = { depositId: rec.deposit["depositId"] as string };
    return { kind: "sync", body };
  }

  /** deposit_accrual_read (SYNC GET): interest from valueDate to asOf on the outstanding principal. */
  accrual(msg: InboundMessage): InboundOutcome | undefined {
    const rec = this.s.deposits.get(msg.params["depositId"] ?? "");
    if (!rec) return this.s.unknown("deposit", msg.params["depositId"] ?? "");
    const foreign = this.s.notHolder(msg, rec.holder, `deposit ${String(rec.deposit["depositId"])}`);
    if (foreign) return foreign;
    let asOf: CivilDate;
    try {
      asOf = msg.query["asOf"] ? parseDate(msg.query["asOf"]) : this.s.today();
    } catch {
      return { kind: "nack", code: "FD-PROTOCOL-9102", message: `asOf ${String(msg.query["asOf"])} is not an ISO date`, fieldPath: "/asOf" };
    }
    const basis = this.depositBasis(rec.deposit);
    const maturity = parseDate(String(rec.deposit["maturityDate"]));
    const until = daysBetween(asOf, maturity) < 0 ? maturity : daysBetween(asOf, basis.valueDate) > 0 ? basis.valueDate : asOf;
    const gross = accrue(basis, until).interest;
    const body = personalize(this.s.opts.templates.templates["deposit_accrual_read"]!.response!.body, { ids: {}, advanceVersion: false });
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
    const rec = this.s.deposits.get(msg.params["depositId"] ?? "");
    if (!rec) return this.s.unknown("deposit", msg.params["depositId"] ?? "");
    const foreign = this.s.notHolder(msg, rec.holder, `deposit ${String(rec.deposit["depositId"])}`);
    if (foreign) return foreign;
    const m = msg.body!["message"] as JsonObject;
    const type = String(m["requestType"]);
    const body = personalize(this.s.opts.templates.templates["servicing_request_preview"]!.response!.body, { ids: {}, advanceVersion: false });
    (body["fdEnvelope"] as JsonObject)["correlation"] = { depositId: rec.deposit["depositId"] as string };
    const supported = (this.s.scheme["capabilities"] as JsonObject)["servicingActionsSupported"] as string[];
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
      asOf = typeof m["requestedEffectiveDate"] === "string" ? parseDate(m["requestedEffectiveDate"] as string) : this.s.today();
    } catch {
      return { kind: "nack", code: "FD-PROTOCOL-9102", message: "requestedEffectiveDate is not an ISO date", fieldPath: "/message/requestedEffectiveDate" };
    }
    const basis = this.depositBasis(d);
    const maturity = parseDate(String(d["maturityDate"]));
    if (daysBetween(basis.valueDate, asOf) < 0 || daysBetween(asOf, maturity) <= 0) {
      return { kind: "nack", code: "FD-SERVICING-0011", message: `${formatDate(asOf)} is not between the value date and maturity` };
    }
    const pwt = withdrawalTermsOf(d["prematureWithdrawalTerms"] as JsonObject);
    const lockIn = this.s.scheme["lockInPeriod"] ? tenureOf(this.s.scheme["lockInPeriod"]) : undefined;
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
            schemeMinimum: amountOf((this.s.scheme["amountBounds"] as JsonObject)["min"]),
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
    const runRate = this.m.pricing.cardRate(rec.category, basis.payout, slabAmount, basis.valueDate, runDays);
    const lowest = lowestRate(this.s.rateCard, rec.category, basis.payout);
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
      validUntil: istTimestamp(new Date(this.s.now().getTime() + 30 * 60_000)), // P-7
    };
    if (type === "PARTIAL_WITHDRAWAL") {
      const pt = d["partialWithdrawalTerms"] as JsonObject;
      const treatment = String(pt["remainderTreatment"]) as "CONTINUES_AT_CONTRACTED_RATE" | "REPRICED_FOR_REMAINING_AMOUNT" | "REBOOKED";
      const tenureDays = daysBetween(basis.valueDate, maturity);
      const rate =
        treatment === "CONTINUES_AT_CONTRACTED_RATE"
          ? undefined
          : this.m.pricing.cardRate(rec.category, basis.payout, fig.principalRemaining, treatment === "REBOOKED" ? asOf : basis.valueDate, treatment === "REBOOKED" ? daysBetween(asOf, maturity) : tenureDays);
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
    this.s.previews.set(previewId, preview);
    body["message"] = { requestType: type, previewApplicable: true, closurePreview: preview };
    return { kind: "sync", body };
  }
}
