import type { CivilDate } from "./dates.ts";
import { addMonths, compareDates, daysBetween, isLeap } from "./dates.ts";
import type { RoundingRule } from "./ratio.ts";
import { Ratio } from "./ratio.ts";

/**
 * The normative interest computation — `Compounding.description` in the spec, step by step.
 * Every interest figure in the protocol is computed this way, and two conformant
 * implementations agree to the paisa.
 */

export type CompoundingFrequency = "SIMPLE" | "MONTHLY" | "QUARTERLY" | "HALF_YEARLY" | "ANNUAL";
export type PayoutFrequency = "MONTHLY" | "QUARTERLY" | "HALF_YEARLY" | "ANNUAL" | "CUMULATIVE";
export type DayCountConvention = "ACT_365" | "ACT_366" | "ACT_ACT" | "THIRTY_360";

export const PERIODS_PER_YEAR: Record<Exclude<CompoundingFrequency, "SIMPLE">, number> = { MONTHLY: 12, QUARTERLY: 4, HALF_YEARLY: 2, ANNUAL: 1 };

/** What the computation needs about a deposit. */
export interface Basis {
  principal: Ratio;
  /** Annual rate as a fraction: 8.00 % is 2/25 ("The rate is the Rate value as a fraction"). */
  rate: Ratio;
  valueDate: CivilDate;
  frequency: CompoundingFrequency;
  dayCount: DayCountConvention;
  rounding: RoundingRule;
  payout: PayoutFrequency;
}

/**
 * Step 1 — periods. Anchored on valueDate at `frequency`: the k-th period ends k periods after
 * valueDate, counted from valueDate each time, with the month-end roll-back. The last period
 * ends at `until`; where that is not a period end, it is broken. SIMPLE is one period.
 */
export function periods(valueDate: CivilDate, until: CivilDate, frequency: CompoundingFrequency | PayoutFrequency): [CivilDate, CivilDate][] {
  if (compareDates(until, valueDate) < 0) throw new RangeError("until is before the value date");
  if (frequency === "SIMPLE" || frequency === "CUMULATIVE") return [[valueDate, until]];
  const step = 12 / PERIODS_PER_YEAR[frequency];
  const ends: CivilDate[] = [];
  for (let k = 1; ; k++) {
    const end = addMonths(valueDate, k * step);
    if (compareDates(end, until) >= 0) break;
    ends.push(end);
  }
  ends.push(until);
  return ends.map((end, i) => [i === 0 ? valueDate : ends[i - 1]!, end]);
}

/** Step 2 — the day fraction, by convention. */
export function dayFraction(start: CivilDate, end: CivilDate, convention: DayCountConvention): Ratio {
  switch (convention) {
    case "ACT_365":
      return Ratio.of(daysBetween(start, end), 365);
    case "ACT_366":
      return Ratio.of(daysBetween(start, end), 366);
    case "ACT_ACT": {
      // The days falling in each calendar year over that year's length, summed.
      let total = Ratio.ZERO;
      let cursor = start;
      while (compareDates(cursor, end) < 0) {
        const nextYear: CivilDate = { y: cursor.y + 1, m: 1, d: 1 };
        const boundary = compareDates(nextYear, end) < 0 ? nextYear : end;
        total = total.add(Ratio.of(daysBetween(cursor, boundary), isLeap(cursor.y) ? 366 : 365));
        cursor = boundary;
      }
      return total;
    }
    case "THIRTY_360": {
      // 30E/360: day 31 counts as 30 at either end.
      const d1 = Math.min(start.d, 30);
      const d2 = Math.min(end.d, 30);
      return Ratio.of(360 * (end.y - start.y) + 30 * (end.m - start.m) + (d2 - d1), 360);
    }
  }
}

export interface AccrualLine {
  start: CivilDate;
  end: CivilDate;
  /** This period's interest, rounded to paisa once. */
  interest: Ratio;
}

export interface Accrual {
  /** Sum of the periods' interest. */
  interest: Ratio;
  /** Cumulative: principal plus every period's interest. Non-cumulative: the principal. */
  balance: Ratio;
  lines: AccrualLine[];
}

/**
 * Steps 2 and 3. Interest from valueDate to `until`. Period interest = opening balance × rate
 * × day fraction, rounded to paisa by the rounding rule, once per period. Cumulative: each
 * period's interest joins the balance at its end. Non-cumulative: interest is paid each period
 * and the balance does not change; its periods are the payout periods, because nothing compounds.
 *
 * `rate` and `principal` override the basis — for a withdrawal priced at another rate, or a
 * remainder on a smaller principal.
 */
export function accrue(basis: Basis, until: CivilDate, over: { rate?: Ratio; principal?: Ratio } = {}): Accrual {
  const rate = over.rate ?? basis.rate;
  let balance = over.principal ?? basis.principal;
  const cumulative = basis.payout === "CUMULATIVE";
  const schedule = cumulative ? basis.frequency : basis.payout;
  let total = Ratio.ZERO;
  const lines: AccrualLine[] = [];
  for (const [start, end] of periods(basis.valueDate, until, schedule)) {
    const interest = balance.mul(rate).mul(dayFraction(start, end, basis.dayCount)).round(basis.rounding);
    lines.push({ start, end, interest });
    total = total.add(interest);
    if (cumulative) balance = balance.add(interest);
  }
  return { interest: total, balance, lines };
}

/**
 * Step 4 — effectiveYield = (1 + r/n)^n − 1 for a cumulative deposit, n the periods per year;
 * r for a non-cumulative or SIMPLE one. As a percentage, to two decimals HALF_UP.
 */
export function effectiveYield(rate: Ratio, frequency: CompoundingFrequency, payout: PayoutFrequency): Ratio {
  if (payout !== "CUMULATIVE" || frequency === "SIMPLE") return rate.mul(Ratio.of(100)).round("HALF_UP_TO_PAISA");
  const n = PERIODS_PER_YEAR[frequency];
  return Ratio.ONE.add(rate.div(Ratio.of(n))).pow(n).sub(Ratio.ONE).mul(Ratio.of(100)).round("HALF_UP_TO_PAISA");
}
