import { describe, expect, it } from "vitest";
import { dayFraction, effectiveYield, roundBy, runInterest } from "../src/engine/interest.js";

/** The spec's reference basis: quarterly compounding, ACT_365, half-up to paisa. */
const Q = { frequency: "QUARTERLY", dayCountConvention: "ACT_365", roundingRule: "HALF_UP_TO_PAISA" };

describe("normative interest (Compounding)", () => {
  // Matches the spec's Compounding worked example to the paisa, period by period.
  it("the spec's worked example: ₹5,00,000 at 8.00 %, quarterly, ACT_365, one year from 18 Sep 2026", () => {
    const r = runInterest(50_000_000n, "8.00", Q, "CUMULATIVE", "2026-09-18", "2027-09-18");
    expect(r.periods).toEqual([997_260n, 1_005_973n, 1_048_613n, 1_069_758n]);
    expect(r.maturity).toBe(54_121_604n);
    expect(effectiveYield("8.00", Q, "CUMULATIVE")).toBe("8.24");
  });
  // A payout deposit does not compound: maturity returns the principal only.
  it("non-cumulative pays out and returns the principal; its yield is the rate", () => {
    const r = runInterest(10_000_000n, "7.50", Q, "QUARTERLY", "2026-09-18", "2027-09-18");
    expect(r.maturity).toBe(10_000_000n);
    expect(r.periods).toHaveLength(4);
    expect(effectiveYield("7.50", Q, "QUARTERLY")).toBe("7.50");
  });
  // Two months is short of one quarter: one broken period, simple interest for 61 days.
  it("a broken last period earns simple interest for its days", () => {
    const r = runInterest(10_000_000n, "8.00", Q, "CUMULATIVE", "2026-09-18", "2026-11-18");
    expect(r.periods).toHaveLength(1);
    expect(r.periods[0]).toBe(roundBy(10_000_000n * 8n * 61n, 100n * 365n, "HALF_UP_TO_PAISA"));
  });
  // ACT_ACT across a year end and a leap year, 30/360 on a month end, and the three rounding rules on an exact half.
  it("day counts and rounding rules", () => {
    expect(dayFraction("2027-12-01", "2028-03-01", "ACT_ACT")).toEqual([31n * 366n + 60n * 365n, 365n * 366n]);
    expect(dayFraction("2026-01-31", "2026-02-28", "THIRTY_360")).toEqual([28n, 360n]);
    expect(roundBy(5n, 2n, "HALF_EVEN_TO_PAISA")).toBe(2n);
    expect(roundBy(5n, 2n, "HALF_UP_TO_PAISA")).toBe(3n);
    expect(roundBy(5n, 2n, "TRUNCATE_TO_PAISA")).toBe(2n);
  });
});
