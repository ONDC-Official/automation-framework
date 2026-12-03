/**
 * The engine's rules one at a time, at the edges the worked figures do not reach: rounding ties
 * and negatives, day counts across a year end and on the 31st, month-end roll-back anchored on
 * the value date, band boundaries, each partial-withdrawal rejection, and JCS ordering.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Basis, CivilDate, PartialTerms, WithdrawalTerms } from "../src/index.ts";
import {
  accrue,
  addMonths,
  addTenure,
  checkFull,
  checkPartial,
  dayFraction,
  effectiveYield,
  formatDate,
  jcs,
  parseDate,
  periods,
  Ratio,
  remainder,
  selectBand,
  termsDigest,
  withdrawalFigures,
} from "../src/index.ts";

const d = parseDate;
const amt = Ratio.decimal;
const pct = Ratio.percent;
const fmt = (dates: CivilDate[]) => dates.map(formatDate);

const basis = (over: Partial<Basis> = {}): Basis => ({
  principal: amt("100000.00"),
  rate: pct("10.00"),
  valueDate: d("2027-01-01"),
  frequency: "QUARTERLY",
  dayCount: "ACT_365",
  rounding: "HALF_UP_TO_PAISA",
  payout: "CUMULATIVE",
  ...over,
});

describe("rounding to paisa", () => {
  const r = (text: string, rule: "HALF_UP_TO_PAISA" | "HALF_EVEN_TO_PAISA" | "TRUNCATE_TO_PAISA") => amt(text).round(rule).toFixed(2);

  it("HALF_EVEN sends an exact tie to the even paisa", () => {
    assert.equal(r("0.125", "HALF_EVEN_TO_PAISA"), "0.12");
    assert.equal(r("0.135", "HALF_EVEN_TO_PAISA"), "0.14");
    assert.equal(r("0.1251", "HALF_EVEN_TO_PAISA"), "0.13", "above the tie rounds up");
    assert.equal(r("0.1249", "HALF_EVEN_TO_PAISA"), "0.12");
  });

  it("HALF_UP sends a tie away from zero", () => {
    assert.equal(r("0.125", "HALF_UP_TO_PAISA"), "0.13");
    assert.equal(r("-0.125", "HALF_UP_TO_PAISA"), "-0.13");
  });

  it("TRUNCATE goes toward zero, for negatives too", () => {
    assert.equal(r("0.129", "TRUNCATE_TO_PAISA"), "0.12");
    assert.equal(r("-0.129", "TRUNCATE_TO_PAISA"), "-0.12");
  });

  it("negatives mirror positives under HALF_EVEN", () => {
    assert.equal(r("-0.125", "HALF_EVEN_TO_PAISA"), "-0.12");
    assert.equal(r("-0.135", "HALF_EVEN_TO_PAISA"), "-0.14");
  });

  it("rounds the exact value, never an intermediate float", () => {
    // 1/3 of a rupee: 0.333… → 0.33 under every rule.
    for (const rule of ["HALF_UP_TO_PAISA", "HALF_EVEN_TO_PAISA", "TRUNCATE_TO_PAISA"] as const) assert.equal(Ratio.of(1, 3).round(rule).toFixed(2), "0.33");
    assert.equal(Ratio.of(2, 3).round("TRUNCATE_TO_PAISA").toFixed(2), "0.66");
    assert.equal(Ratio.of(2, 3).round("HALF_EVEN_TO_PAISA").toFixed(2), "0.67");
  });

  it("refuses to print a value it would have to round", () => {
    assert.throws(() => Ratio.of(1, 3).toFixed(2), /not exact/);
  });
});

describe("day counts", () => {
  it("ACT_ACT splits a run across 31 December by each year's length", () => {
    // 2027-12-01 → 2028-01-31: 31 days of 2027 (365) + 30 days of 2028 (a leap year, 366).
    assert.ok(dayFraction(d("2027-12-01"), d("2028-01-31"), "ACT_ACT").eq(Ratio.of(31, 365).add(Ratio.of(30, 366))));
    // One that ends exactly on 1 January counts nothing in the new year.
    assert.ok(dayFraction(d("2027-12-01"), d("2028-01-01"), "ACT_ACT").eq(Ratio.of(31, 365)));
  });

  it("ACT_365 and ACT_366 count actual days over a fixed year", () => {
    assert.ok(dayFraction(d("2028-02-01"), d("2028-03-01"), "ACT_365").eq(Ratio.of(29, 365)));
    assert.ok(dayFraction(d("2028-02-01"), d("2028-03-01"), "ACT_366").eq(Ratio.of(29, 366)));
  });

  it("THIRTY_360 counts day 31 as 30 at either end", () => {
    assert.ok(dayFraction(d("2027-01-31"), d("2027-03-31"), "THIRTY_360").eq(Ratio.of(60, 360)));
    assert.ok(dayFraction(d("2027-01-30"), d("2027-01-31"), "THIRTY_360").eq(Ratio.ZERO));
    assert.ok(dayFraction(d("2027-01-15"), d("2028-01-15"), "THIRTY_360").eq(Ratio.ONE));
  });
});

describe("month-end roll-back, anchored on the value date", () => {
  it("rolls 31 January forward to the last day of February, leap or not", () => {
    assert.equal(formatDate(addMonths(d("2027-01-31"), 1)), "2027-02-28");
    assert.equal(formatDate(addMonths(d("2028-01-31"), 1)), "2028-02-29");
  });

  it("counts each period from the value date, so a short month does not shorten the next", () => {
    assert.equal(formatDate(addMonths(d("2027-01-31"), 2)), "2027-03-31");
    const ends = periods(d("2027-01-31"), d("2027-05-31"), "MONTHLY").map(([, end]) => end);
    assert.deepEqual(fmt(ends), ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
  });

  it("a YEAR tenure from 29 February ends on 28 February", () => {
    assert.equal(formatDate(addTenure(d("2028-02-29"), 1, "YEAR")), "2029-02-28");
    assert.equal(formatDate(addTenure(d("2027-09-18"), 200, "DAY")), "2028-04-05");
  });

  it("breaks the last period where it does not land on a period end", () => {
    const ps = periods(d("2027-01-01"), d("2027-08-15"), "QUARTERLY");
    assert.deepEqual(
      ps.map(([s, e]) => `${formatDate(s)}→${formatDate(e)}`),
      ["2027-01-01→2027-04-01", "2027-04-01→2027-07-01", "2027-07-01→2027-08-15"],
    );
  });
});

describe("the interest computation", () => {
  it("simple interest for a whole year is principal × rate", () => {
    const a = accrue(basis({ frequency: "SIMPLE" }), d("2028-01-01"));
    assert.equal(a.interest.toFixed(2), "10000.00");
    assert.equal(a.balance.toFixed(2), "110000.00");
  });

  it("cumulative interest compounds; non-cumulative pays out and leaves the balance alone", () => {
    const cum = accrue(basis(), d("2027-07-01"));
    const first = cum.lines[0]!.interest;
    assert.ok(cum.lines[1]!.interest.cmp(first) > 0, "the second quarter earns on the first quarter's interest");
    const paid = accrue(basis({ payout: "QUARTERLY" }), d("2027-07-01"));
    assert.ok(paid.lines[1]!.interest.cmp(paid.lines[0]!.interest) > 0, "a longer quarter earns more, but not by compounding");
    assert.equal(paid.balance.toFixed(2), "100000.00");
  });

  it("rounds once per period, by the deposit's rule", () => {
    const up = accrue(basis({ rounding: "HALF_UP_TO_PAISA" }), d("2027-04-01"));
    const down = accrue(basis({ rounding: "TRUNCATE_TO_PAISA" }), d("2027-04-01"));
    // 100000 × 10% × 90/365 = 2465.7534… → 2465.75 either way; truncation never exceeds rounding.
    assert.equal(up.interest.toFixed(2), "2465.75");
    assert.ok(down.interest.cmp(up.interest) <= 0);
  });

  it("effectiveYield compounds a cumulative rate and leaves a payout rate alone", () => {
    assert.equal(effectiveYield(pct("8.00"), "QUARTERLY", "CUMULATIVE").toFixed(2), "8.24"); // 1.02^4 − 1 = 8.243216 %
    assert.equal(effectiveYield(pct("8.00"), "QUARTERLY", "QUARTERLY").toFixed(2), "8.00");
    assert.equal(effectiveYield(pct("8.00"), "SIMPLE", "CUMULATIVE").toFixed(2), "8.00");
  });

  it("refuses a run that ends before the value date", () => {
    assert.throws(() => periods(d("2027-01-02"), d("2027-01-01"), "MONTHLY"), /before the value date/);
  });
});

describe("withdrawal bands", () => {
  const terms: WithdrawalTerms = {
    allowed: true,
    bands: [
      { holdingFrom: { duration: 0, unit: "DAY" }, holdingTo: { duration: 6, unit: "MONTH" }, rateApplicable: "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY", penaltyBasis: "RATE_REDUCTION", penaltyValue: amt("1.00"), label: "early" },
      { holdingFrom: { duration: 6, unit: "MONTH" }, rateApplicable: "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY", penaltyBasis: "RATE_REDUCTION", penaltyValue: amt("0.50"), label: "late" },
    ],
  };

  it("holdingTo is exclusive: the day the run reaches it belongs to the next band", () => {
    assert.equal(selectBand(terms, d("2027-01-01"), d("2027-06-30"))?.label, "early");
    assert.equal(selectBand(terms, d("2027-01-01"), d("2027-07-01"))?.label, "late");
  });

  it("measures holding with tenure arithmetic, so month-end value dates roll back", () => {
    // 31 August + 6 months is 28 February: that day is already in the late band.
    assert.equal(selectBand(terms, d("2027-08-31"), d("2028-02-28"))?.label, "early", "2028 is a leap year: 6 months is 29 February");
    assert.equal(selectBand(terms, d("2027-08-31"), d("2028-02-29"))?.label, "late");
  });

  it("applies the band's reduction, and the penalty is the interest forgone (I-1)", () => {
    const b = basis({ frequency: "SIMPLE" });
    const f = withdrawalFigures({ basis: b, amount: b.principal, asOf: d("2027-07-01"), terms, cardRate: pct("7.00") });
    assert.equal(f.band?.label, "late");
    assert.ok(f.rateApplied.eq(pct("6.50")));
    const atCard = accrue(b, d("2027-07-01"), { rate: pct("7.00") }).interest;
    assert.ok(f.penaltyApplied.eq(atCard.sub(f.interestEarned)));
    assert.ok(f.netPayable.eq(b.principal.add(f.interestEarned)), "a rate reduction is not deducted again");
  });

  it("a reduction larger than the card rate applies a rate of zero (I-3)", () => {
    const steep: WithdrawalTerms = { allowed: true, bands: [{ holdingFrom: { duration: 0, unit: "DAY" }, rateApplicable: "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY", penaltyBasis: "RATE_REDUCTION", penaltyValue: amt("5.00") }] };
    const f = withdrawalFigures({ basis: basis(), amount: amt("100000.00"), asOf: d("2027-03-01"), terms: steep, cardRate: pct("3.00") });
    assert.ok(f.rateApplied.eq(Ratio.ZERO));
    assert.equal(f.interestEarned.toFixed(2), "0.00");
  });

  it("before noInterestBefore no interest is paid and no penalty is named", () => {
    const f = withdrawalFigures({ basis: basis(), amount: amt("100000.00"), asOf: d("2027-01-05"), terms: { ...terms, noInterestBefore: { duration: 7, unit: "DAY" } }, cardRate: pct("7.00") });
    assert.equal(f.penaltyBasis, "NONE");
    assert.equal(f.netPayable.toFixed(2), "100000.00");
  });

  it("a FLAT_FEE penalty is deducted from the net", () => {
    const flat: WithdrawalTerms = { allowed: true, bands: [{ holdingFrom: { duration: 0, unit: "DAY" }, rateApplicable: "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY", penaltyBasis: "FLAT_FEE", penaltyValue: amt("250.00") }] };
    const f = withdrawalFigures({ basis: basis({ frequency: "SIMPLE" }), amount: amt("100000.00"), asOf: d("2027-07-01"), terms: flat, cardRate: pct("7.00") });
    assert.ok(f.netPayable.eq(amt("100000.00").add(f.interestEarned).sub(amt("250.00"))));
  });

  it("interest already paid beyond what was earned is recovered, attributed pro rata (I-2)", () => {
    const b = basis({ payout: "QUARTERLY" });
    const f = withdrawalFigures({ basis: b, amount: amt("40000.00"), asOf: d("2027-07-15"), terms, cardRate: pct("2.00"), interestPaidOnDeposit: amt("5000.00") });
    assert.equal(f.interestAlreadyPaid.toFixed(2), "2000.00"); // 5000 × 40000 ÷ 100000
    assert.ok(f.excessInterestRecovered.cmp(Ratio.ZERO) > 0);
    assert.equal(f.interestPayable.toFixed(2), "0.00");
    assert.equal(f.principalRemaining.toFixed(2), "60000.00");
  });

  it("a full withdrawal inside the lock-in, or when not allowed, is refused", () => {
    assert.deepEqual(checkFull({ ...terms, allowed: false }, basis(), d("2027-06-01")), [{ reason: "SERVICING_NOT_PERMITTED_IN_STATE" }]);
    assert.deepEqual(checkFull(terms, basis(), d("2027-02-01"), { duration: 3, unit: "MONTH" }), [{ reason: "WITHIN_LOCK_IN" }]);
    assert.deepEqual(checkFull(terms, basis(), d("2027-04-01"), { duration: 3, unit: "MONTH" }), []);
  });
});

describe("partial-withdrawal eligibility", () => {
  const terms: PartialTerms = {
    allowed: true,
    minimumWithdrawal: amt("10000.00"),
    maximumAmount: amt("60000.00"),
    maximumPercentOfPrincipal: amt("50"),
    multiples: amt("1000.00"),
    minimumRemainingBalance: amt("25000.00"),
    maxPerDeposit: 2,
    minimumHoldingPeriod: { duration: 3, unit: "MONTH" },
  };
  const ctx = (over: Partial<Parameters<typeof checkPartial>[1]> = {}) => ({
    basis: basis(),
    originalPrincipal: amt("100000.00"),
    amount: amt("20000.00"),
    asOf: d("2027-06-01"),
    schemeMinimum: amt("10000.00"),
    withdrawalsSoFar: 0,
    amountPath: "/message/amount",
    ...over,
  });
  const reasons = (t: PartialTerms, c: ReturnType<typeof ctx>) => checkPartial(t, c).map((r) => r.reason);

  it("allows a withdrawal inside every limit", () => {
    assert.deepEqual(checkPartial(terms, ctx()), []);
  });

  it("refuses when not allowed, or for an ineligible payout frequency, and says nothing else", () => {
    assert.deepEqual(reasons({ allowed: false }, ctx()), ["PARTIAL_WITHDRAWAL_NOT_PERMITTED"]);
    assert.deepEqual(reasons({ ...terms, payoutFrequenciesEligible: ["MONTHLY"] }, ctx()), ["PARTIAL_WITHDRAWAL_NOT_PERMITTED"]);
  });

  it("refuses inside the minimum holding period or the scheme's lock-in", () => {
    assert.deepEqual(reasons(terms, ctx({ asOf: d("2027-03-31") })), ["WITHIN_LOCK_IN"]);
    assert.deepEqual(reasons({ allowed: true }, ctx({ lockIn: { duration: 1, unit: "YEAR" } })), ["WITHIN_LOCK_IN"]);
  });

  it("refuses once the per-deposit limit is used", () => {
    assert.deepEqual(reasons(terms, ctx({ withdrawalsSoFar: 2 })), ["WITHDRAWAL_LIMIT_REACHED"]);
  });

  it("refuses below the minimum, at fieldPath", () => {
    assert.deepEqual(checkPartial(terms, ctx({ amount: amt("5000.00") })), [{ reason: "WITHDRAWAL_BELOW_MINIMUM", fieldPath: "/message/amount" }]);
  });

  it("the lower of the amount cap and the percentage cap binds", () => {
    assert.deepEqual(reasons(terms, ctx({ amount: amt("51000.00") })), ["WITHDRAWAL_ABOVE_MAXIMUM"], "50 % of 100000 is below the 60000 cap");
    assert.deepEqual(reasons({ ...terms, maximumPercentOfPrincipal: amt("80") }, ctx({ amount: amt("61000.00") })), ["WITHDRAWAL_ABOVE_MAXIMUM"]);
    assert.deepEqual(reasons(terms, ctx({ amount: amt("50000.00") })), [], "exactly at the cap is allowed");
  });

  it("refuses an amount that is not a multiple", () => {
    assert.deepEqual(reasons(terms, ctx({ amount: amt("20500.00") })), ["WITHDRAWAL_NOT_IN_MULTIPLES"]);
  });

  it("refuses when the remainder would fall below the minimum, falling back to the scheme's minimum", () => {
    assert.deepEqual(reasons({ ...terms, maximumPercentOfPrincipal: amt("100"), maximumAmount: amt("100000.00") }, ctx({ amount: amt("80000.00") })), ["REMAINDER_BELOW_MINIMUM"]);
    assert.deepEqual(reasons({ allowed: true }, ctx({ amount: amt("95000.00") })), ["REMAINDER_BELOW_MINIMUM"]);
  });

  it("reports every rule a request breaks", () => {
    assert.deepEqual(reasons(terms, ctx({ amount: amt("5500.00"), withdrawalsSoFar: 2 })), ["WITHDRAWAL_LIMIT_REACHED", "WITHDRAWAL_BELOW_MINIMUM", "WITHDRAWAL_NOT_IN_MULTIPLES"]);
  });
});

describe("the remainder of a partial withdrawal", () => {
  it("CONTINUES keeps the contracted rate and the value date", () => {
    const b = basis();
    const r = remainder(b, amt("60000.00"), d("2027-06-01"), d("2028-01-01"), "CONTINUES_AT_CONTRACTED_RATE");
    assert.ok(r.rate.eq(b.rate));
    assert.ok(r.maturityAmount.eq(accrue({ ...b, principal: amt("60000.00") }, d("2028-01-01")).balance));
  });

  it("REBOOKED starts a new deposit on the withdrawal date, and needs the card's rate", () => {
    assert.throws(() => remainder(basis(), amt("60000.00"), d("2027-06-01"), d("2028-01-01"), "REBOOKED"), /needs the card's rate/);
    const r = remainder(basis(), amt("60000.00"), d("2027-06-01"), d("2028-01-01"), "REBOOKED", pct("6.00"));
    assert.ok(r.maturityAmount.eq(accrue({ ...basis(), principal: amt("60000.00"), rate: pct("6.00"), valueDate: d("2027-06-01") }, d("2028-01-01")).balance));
  });

  it("a non-cumulative remainder lists only the payouts still to come", () => {
    const r = remainder(basis({ payout: "QUARTERLY" }), amt("60000.00"), d("2027-05-15"), d("2028-01-01"), "CONTINUES_AT_CONTRACTED_RATE");
    assert.deepEqual(fmt(r.payoutSchedule.map((l) => l.end)), ["2027-07-01", "2027-10-01", "2028-01-01"]);
  });
});

describe("the terms digest", () => {
  it("JCS sorts members by UTF-16 code units, recursively, and keeps array order", () => {
    assert.equal(jcs({ b: 1, a: { d: [2, 1], c: null } }), '{"a":{"c":null,"d":[2,1]},"b":1}');
    // RFC 8785 §3.2.3's sorting example: by UTF-16 units, so the emoji's surrogate sorts before U+FB33.
    const keys = ["€", "\r", "דּ", "1", "😀", "\u0080", "ö"];
    // Compared as text: a parsed object would move the integer-like key "1" to the front again.
    const expected = ["\r", "1", "\u0080", "ö", "€", "😀", "דּ"];
    assert.equal(jcs(Object.fromEntries(keys.map((k) => [k, 0]))), `{${expected.map((k) => `${JSON.stringify(k)}:0`).join(",")}}`);
  });

  it("JCS writes numbers as ECMAScript does, and refuses what JSON cannot hold", () => {
    assert.equal(jcs([1.0, 1e21, -0, 0.000001]), "[1,1e+21,0,0.000001]");
    assert.throws(() => jcs(Number.NaN), /non-finite/);
  });

  it("digests only the listed members, so the signature and the digest itself do not change it", () => {
    const quote = { quoteId: "QT-1", requestedAmount: { amount: "500000.00", currency: "INR", minorUnits: 2 }, validTill: "2027-01-01T10:00:00.000+05:30" };
    const base = termsDigest(quote);
    assert.equal(base.algorithm, "BLAKE2B-512-JCS");
    assert.equal(Buffer.from(base.value, "base64").length, 64);
    assert.equal(termsDigest({ ...quote, signature: "x", termsDigest: base, signatureKeyId: "k" }).value, base.value);
    assert.notEqual(termsDigest({ ...quote, validTill: "2027-01-01T10:00:00.001+05:30" }).value, base.value);
  });
});
