import type { CivilDate, TenureUnit } from "./dates.ts";
import { addTenure, compareDates, daysBetween } from "./dates.ts";
import type { AccrualLine, Basis } from "./interest.ts";
import { accrue } from "./interest.ts";
import { Ratio } from "./ratio.ts";

/**
 * A withdrawal's figures — `ClosurePreview.description` in the spec:
 *
 *   interest earned        the normative computation on `principal`, valueDate → asOfDate, at rateApplied
 *   interestAlreadyPaid    interest the deposit already paid out, attributed to the withdrawn
 *                          principal pro rata (a cumulative deposit has paid none)
 *   interestPayable        max(0, earned − interestAlreadyPaid)
 *   excessInterestRecovered max(0, interestAlreadyPaid − earned)
 *   penaltyApplied         RATE_REDUCTION: informational, the interest forgone; FLAT_FEE: deducted
 *   netPayable             principal + interestPayable − excessInterestRecovered
 *                          − penaltyApplied (FLAT_FEE only) − charges − tdsDeducted
 *
 * Interpretations where the prose leaves a choice (recorded, and matched by the protocol
 * repository's reference computation on all 134 worked figures):
 *   I-1 "the interest forgone" = the normative interest at the rate before the reduction, minus
 *       the normative interest at rateApplied, on the same principal and dates.
 *   I-2 "pro rata" = interest paid on the deposit × withdrawn principal ÷ the deposit's
 *       principal, rounded to paisa once by the deposit's rounding rule.
 *   I-3 a reduction that would take the rate below zero applies a rate of zero.
 */

export interface Tenure {
  duration: number;
  unit: TenureUnit;
}

export type PenaltyBasis = "RATE_REDUCTION" | "FLAT_FEE" | "NONE";
export type WithdrawalRateBasis = "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY" | "LOWEST_CARD_RATE_LESS_PENALTY" | "NO_INTEREST";

export interface Band {
  holdingFrom: Tenure;
  holdingTo?: Tenure;
  rateApplicable: WithdrawalRateBasis;
  penaltyBasis: PenaltyBasis;
  /** A percentage (Rate.value) under RATE_REDUCTION, an amount under FLAT_FEE. */
  penaltyValue?: Ratio;
  label?: string;
}

export interface WithdrawalTerms {
  allowed: boolean;
  minimumHoldingPeriod?: Tenure;
  noInterestBefore?: Tenure;
  bands: Band[];
}

/** Has the deposit run at least `t` by `asOf`? Measured with the date arithmetic a tenure uses. */
export function hasRun(valueDate: CivilDate, asOf: CivilDate, t: Tenure): boolean {
  return compareDates(addTenure(valueDate, t.duration, t.unit), asOf) <= 0;
}

/** The band whose [holdingFrom, holdingTo) holds the run from valueDate to asOf. */
export function selectBand(terms: WithdrawalTerms, valueDate: CivilDate, asOf: CivilDate): Band | undefined {
  return terms.bands.find((b) => hasRun(valueDate, asOf, b.holdingFrom) && (b.holdingTo === undefined || !hasRun(valueDate, asOf, b.holdingTo)));
}

export interface WithdrawalInput {
  basis: Basis;
  /** Principal withdrawn: all of it for a full withdrawal. */
  amount: Ratio;
  asOf: CivilDate;
  terms: WithdrawalTerms;
  /**
   * The booked rate card's rate (a fraction) for the run period and slab — or, under
   * LOWEST_CARD_RATE_LESS_PENALTY, the card's lowest rate. The caller reads it from the card.
   */
  cardRate: Ratio;
  /** Interest the deposit has paid out so far, on its whole principal (non-cumulative). */
  interestPaidOnDeposit?: Ratio;
  charges?: Ratio;
  tds?: Ratio;
}

export interface WithdrawalFigures {
  band: Band | undefined;
  principal: Ratio;
  principalRemaining: Ratio;
  /** Fraction. */
  rateApplied: Ratio;
  interestEarned: Ratio;
  interestAlreadyPaid: Ratio;
  interestPayable: Ratio;
  excessInterestRecovered: Ratio;
  penaltyBasis: PenaltyBasis;
  penaltyApplied: Ratio;
  charges: Ratio;
  tdsDeducted: Ratio;
  netPayable: Ratio;
}

export function withdrawalFigures(input: WithdrawalInput): WithdrawalFigures {
  const { basis, amount, asOf, terms } = input;
  const band = selectBand(terms, basis.valueDate, asOf);
  const noInterest = terms.noInterestBefore !== undefined && !hasRun(basis.valueDate, asOf, terms.noInterestBefore);

  let before: Ratio; // the rate before any reduction
  let reduction = Ratio.ZERO;
  if (noInterest || !band || band.rateApplicable === "NO_INTEREST") {
    before = Ratio.ZERO;
  } else {
    before = input.cardRate;
    if (band.penaltyBasis === "RATE_REDUCTION") reduction = (band.penaltyValue ?? Ratio.ZERO).div(Ratio.of(100));
  }
  const rateApplied = Ratio.max(Ratio.ZERO, before.sub(reduction)); // I-3

  const earned = accrue(basis, asOf, { rate: rateApplied, principal: amount }).interest;
  const penaltyBasis: PenaltyBasis = noInterest || !band ? "NONE" : band.penaltyBasis;
  let penalty = Ratio.ZERO;
  if (penaltyBasis === "RATE_REDUCTION") penalty = accrue(basis, asOf, { rate: before, principal: amount }).interest.sub(earned); // I-1
  if (penaltyBasis === "FLAT_FEE") penalty = band?.penaltyValue ?? Ratio.ZERO;

  const paidOnDeposit = basis.payout === "CUMULATIVE" ? Ratio.ZERO : (input.interestPaidOnDeposit ?? Ratio.ZERO);
  const alreadyPaid = paidOnDeposit.mul(amount).div(basis.principal).round(basis.rounding); // I-2
  const payable = Ratio.max(Ratio.ZERO, earned.sub(alreadyPaid));
  const excess = Ratio.max(Ratio.ZERO, alreadyPaid.sub(earned));
  const charges = input.charges ?? Ratio.ZERO;
  const tds = input.tds ?? Ratio.ZERO;
  const net = amount.add(payable).sub(excess).sub(penaltyBasis === "FLAT_FEE" ? penalty : Ratio.ZERO).sub(charges).sub(tds);
  return {
    band,
    principal: amount,
    principalRemaining: basis.principal.sub(amount),
    rateApplied,
    interestEarned: earned,
    interestAlreadyPaid: alreadyPaid,
    interestPayable: payable,
    excessInterestRecovered: excess,
    penaltyBasis,
    penaltyApplied: penalty,
    charges,
    tdsDeducted: tds,
    netPayable: net,
  };
}

/** Interest a non-cumulative deposit has paid by `asOf`: every payout period that has ended. */
export function interestPaidBy(basis: Basis, asOf: CivilDate, maturity: CivilDate): Ratio {
  return accrue(basis, maturity)
    .lines.filter((l) => compareDates(l.end, asOf) <= 0)
    .reduce((s, l) => s.add(l.interest), Ratio.ZERO);
}

export type RemainderTreatment = "CONTINUES_AT_CONTRACTED_RATE" | "REPRICED_FOR_REMAINING_AMOUNT" | "REBOOKED";

export interface Remainder {
  treatment: RemainderTreatment;
  /** Fraction. */
  rate: Ratio;
  maturityDate: CivilDate;
  maturityAmount: Ratio;
  /** Payouts still to come on the remainder; empty for a cumulative deposit. */
  payoutSchedule: AccrualLine[];
}

/**
 * What the remaining principal becomes (RemainderTreatment). CONTINUES and REPRICED carry on as
 * if booked for the remaining amount on the original valueDate, at the contracted rate or at the
 * card's rate for that amount; REBOOKED is a new deposit from asOf to the original maturity, at
 * `rate`. `rate` is required for REPRICED and REBOOKED and is the caller's card lookup.
 */
export function remainder(basis: Basis, remaining: Ratio, asOf: CivilDate, maturity: CivilDate, treatment: RemainderTreatment, rate?: Ratio): Remainder {
  if (treatment !== "CONTINUES_AT_CONTRACTED_RATE" && rate === undefined) throw new RangeError(`${treatment} needs the card's rate`);
  const r = treatment === "CONTINUES_AT_CONTRACTED_RATE" ? basis.rate : rate!;
  const b: Basis = treatment === "REBOOKED" ? { ...basis, principal: remaining, rate: r, valueDate: asOf } : { ...basis, principal: remaining, rate: r };
  const acc = accrue(b, maturity);
  return {
    treatment,
    rate: r,
    maturityDate: maturity,
    maturityAmount: acc.balance,
    payoutSchedule: basis.payout === "CUMULATIVE" ? [] : acc.lines.filter((l) => compareDates(l.end, asOf) > 0),
  };
}

export interface PartialTerms {
  allowed: boolean;
  minimumWithdrawal?: Ratio;
  maximumAmount?: Ratio;
  maximumPercentOfPrincipal?: Ratio;
  multiples?: Ratio;
  minimumRemainingBalance?: Ratio;
  maxPerDeposit?: number;
  minimumHoldingPeriod?: Tenure;
  payoutFrequenciesEligible?: string[];
}

export interface Rejection {
  reason: string;
  fieldPath?: string;
}

/**
 * Whether a partial withdrawal of `amount` is allowed (PartialWithdrawalTerms), in the spec's
 * reason codes. `amountPath` is where the amount sits in the payload, for `fieldPath`.
 */
export function checkPartial(
  t: PartialTerms,
  ctx: { basis: Basis; originalPrincipal: Ratio; amount: Ratio; asOf: CivilDate; schemeMinimum: Ratio; lockIn?: Tenure; withdrawalsSoFar: number; amountPath: string },
): Rejection[] {
  const out: Rejection[] = [];
  const { basis, amount, asOf } = ctx;
  if (!t.allowed || (t.payoutFrequenciesEligible && !t.payoutFrequenciesEligible.includes(basis.payout))) {
    return [{ reason: "PARTIAL_WITHDRAWAL_NOT_PERMITTED" }];
  }
  if ((ctx.lockIn && !hasRun(basis.valueDate, asOf, ctx.lockIn)) || (t.minimumHoldingPeriod && !hasRun(basis.valueDate, asOf, t.minimumHoldingPeriod))) {
    out.push({ reason: "WITHIN_LOCK_IN" });
  }
  if (t.maxPerDeposit !== undefined && ctx.withdrawalsSoFar >= t.maxPerDeposit) out.push({ reason: "WITHDRAWAL_LIMIT_REACHED" });
  if (t.minimumWithdrawal && amount.cmp(t.minimumWithdrawal) < 0) out.push({ reason: "WITHDRAWAL_BELOW_MINIMUM", fieldPath: ctx.amountPath });
  const caps: Ratio[] = [];
  if (t.maximumAmount) caps.push(t.maximumAmount);
  if (t.maximumPercentOfPrincipal) caps.push(ctx.originalPrincipal.mul(t.maximumPercentOfPrincipal).div(Ratio.of(100)));
  const cap = caps.reduce<Ratio | undefined>((m, c) => (m === undefined || c.cmp(m) < 0 ? c : m), undefined); // the lower binds
  if (cap && amount.cmp(cap) > 0) out.push({ reason: "WITHDRAWAL_ABOVE_MAXIMUM", fieldPath: ctx.amountPath });
  if (t.multiples && amount.div(t.multiples).den !== 1n) out.push({ reason: "WITHDRAWAL_NOT_IN_MULTIPLES", fieldPath: ctx.amountPath });
  const minRemaining = t.minimumRemainingBalance ?? ctx.schemeMinimum;
  if (basis.principal.sub(amount).cmp(minRemaining) < 0) out.push({ reason: "REMAINDER_BELOW_MINIMUM", fieldPath: ctx.amountPath });
  return out;
}

/** Whether a full premature withdrawal is allowed on `asOf`. */
export function checkFull(terms: WithdrawalTerms, basis: Basis, asOf: CivilDate, lockIn?: Tenure): Rejection[] {
  if (!terms.allowed) return [{ reason: "SERVICING_NOT_PERMITTED_IN_STATE" }];
  if ((lockIn && !hasRun(basis.valueDate, asOf, lockIn)) || (terms.minimumHoldingPeriod && !hasRun(basis.valueDate, asOf, terms.minimumHoldingPeriod))) {
    return [{ reason: "WITHIN_LOCK_IN" }];
  }
  return [];
}

export const runDays = (valueDate: CivilDate, asOf: CivilDate) => daysBetween(valueDate, asOf);
