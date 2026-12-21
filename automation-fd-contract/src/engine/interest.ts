/**
 * The spec's normative interest computation (`Compounding`), exactly, in paise (BigInt).
 *
 * Periods are anchored on the value date at the compounding frequency (each period end counted
 * from the value date, a missing day rolling back to the month's last); the last period ends on
 * the maturity date and, where that is not a period end, is broken and earns simple interest for
 * its days. Period interest = balance × rate × day fraction, rounded to paisa once per period.
 * Cumulative: interest joins the balance. Non-cumulative: interest is paid out; the maturity
 * amount is the principal.
 */
import { addTenure } from "./time.js";

/** The scheme's `Compounding` block: how often interest compounds, the day count and the rounding rule. */
export interface CompoundingBasis {
  frequency: string;
  dayCountConvention: string;
  roundingRule: string;
}

/** Period length in months per frequency; SIMPLE has none (a single period to maturity). */
const MONTHS: Record<string, number> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUAL: 12 };
/** Compounding periods per year, the n in the effective-yield formula. */
const PER_YEAR: Record<string, bigint> = { MONTHLY: 12n, QUARTERLY: 4n, HALF_YEARLY: 2n, ANNUAL: 1n };

/** A decimal string as a fraction: "8.00" → [800n, 100n]. */
function decimal(text: string): [bigint, bigint] {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) throw new Error(`not a decimal: ${text}`);
  const frac = m[3] ?? "";
  const num = BigInt(m[2] + frac) * (m[1] ? -1n : 1n);
  return [num, 10n ** BigInt(frac.length)];
}

const ms = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const daysBetween = (a: string, b: string): number => Math.round((ms(b) - ms(a)) / 86_400_000);
const isLeap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** The day fraction from `from` to `to` (exclusive of `from`), by the convention, as [num, den]. */
export function dayFraction(from: string, to: string, convention: string): [bigint, bigint] {
  switch (convention) {
    case "ACT_365":
      return [BigInt(daysBetween(from, to)), 365n];
    case "ACT_366":
      return [BigInt(daysBetween(from, to)), 366n];
    case "THIRTY_360": {
      // 30/360: every month counts 30 days, a 31st counts as the 30th.
      const [y1, m1, d1] = from.split("-").map(Number) as [number, number, number];
      const [y2, m2, d2] = to.split("-").map(Number) as [number, number, number];
      return [BigInt((y2 - y1) * 360 + (m2 - m1) * 30 + (Math.min(d2, 30) - Math.min(d1, 30))), 360n];
    }
    // Actual/actual: the span is split at each 1 January and each piece divided by its own year's
    // length (365 or 366); the pieces are summed as exact fractions.
    case "ACT_ACT": {
      let num = 0n;
      let den = 1n;
      let cur = from;
      while (cur < to) {
        const y = Number(cur.slice(0, 4));
        const yearEnd = `${y + 1}-01-01`;
        const end = yearEnd < to ? yearEnd : to;
        const len = isLeap(y) ? 366n : 365n;
        num = num * len + BigInt(daysBetween(cur, end)) * den;
        den = den * len;
        cur = end;
      }
      return [num, den];
    }
    default:
      throw new Error(`unknown day-count convention ${convention}`);
  }
}

/** num/den rounded to an integer by the rule (num, den > 0). */
export function roundBy(num: bigint, den: bigint, rule: string): bigint {
  const q = num / den;
  const r = num % den;
  if (r === 0n || rule === "TRUNCATE_TO_PAISA") return q;
  if (rule === "HALF_UP_TO_PAISA") return 2n * r >= den ? q + 1n : q;
  // Banker's rounding: an exact half goes to the even paisa.
  if (rule === "HALF_EVEN_TO_PAISA") return 2n * r > den || (2n * r === den && q % 2n === 1n) ? q + 1n : q;
  throw new Error(`unknown rounding rule ${rule}`);
}

/** The period ends from valueDate to maturityDate: k periods of `months` each, then maturity. */
function periodEnds(valueDate: string, maturityDate: string, months: number | undefined): string[] {
  const ends: string[] = [];
  if (months)
    for (let k = 1; ; k++) {
      const e = addTenure(valueDate, { duration: k * months, unit: "MONTH" });
      if (e >= maturityDate) break;
      ends.push(e);
    }
  ends.push(maturityDate);
  return ends;
}

export interface InterestRun {
  /** Interest per period, in paise, in order. */
  periods: bigint[];
  /** The maturity amount, in paise. */
  maturity: bigint;
}

/**
 * Runs the computation for a deposit. `payoutFrequency` CUMULATIVE compounds at the basis
 * frequency; any other pays out at its own frequency and does not compound.
 */
export function runInterest(principal: bigint, rate: string, basis: CompoundingBasis, payoutFrequency: string, valueDate: string, maturityDate: string): InterestRun {
  const [rn, rd] = decimal(rate);
  // A cumulative deposit compounds at the basis frequency; a payout deposit's periods are its payout
  // periods, each paying interest on the unchanged principal.
  const cumulative = payoutFrequency === "CUMULATIVE";
  const months = cumulative ? MONTHS[basis.frequency] : MONTHS[payoutFrequency];
  let balance = principal;
  const periods: bigint[] = [];
  let from = valueDate;
  for (const to of periodEnds(valueDate, maturityDate, basis.frequency === "SIMPLE" ? undefined : months)) {
    const [fn, fd] = dayFraction(from, to, basis.dayCountConvention);
    // balance × (rn / rd / 100) × (fn / fd): the rate is a percentage; one rounding per period.
    const interest = roundBy(balance * rn * fn, rd * 100n * fd, basis.roundingRule);
    periods.push(interest);
    if (cumulative) balance += interest;
    from = to;
  }
  return { periods, maturity: balance };
}

/** effectiveYield as the spec states it, a percentage to two decimals HALF_UP ("8.24"). */
export function effectiveYield(rate: string, basis: CompoundingBasis, payoutFrequency: string): string {
  const [rn, rd] = decimal(rate);
  const n = payoutFrequency === "CUMULATIVE" ? PER_YEAR[basis.frequency] : undefined;
  let num: bigint;
  let den: bigint;
  if (!n) {
    num = rn;
    den = rd;
  } else {
    // ((1 + r/n)^n − 1) × 100, r = rn / (rd × 100)
    const base = rd * 100n * n;
    den = base ** n;
    num = ((base + rn) ** n - den) * 100n;
  }
  const hundredths = roundBy(num * 100n, den, "HALF_UP_TO_PAISA");
  const sign = hundredths < 0n ? "-" : "";
  const abs = hundredths < 0n ? -hundredths : hundredths;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}
