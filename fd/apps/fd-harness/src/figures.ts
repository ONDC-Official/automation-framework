/**
 * The spec's normative computations, written from its text alone (`Compounding.description`
 * steps 1–4, `TermsDigest` steps 1–4). Money is held as whole paise (BigInt) and every
 * intermediate value as an exact fraction of paise, so nothing is rounded until a step says so.
 */
import { createHash } from "node:crypto";
import type { Json, Obj, Spec } from "./spec.ts";

// ── fractions ──────────────────────────────────────────────────────────────────────────────

/** n/d with d > 0, not necessarily reduced. */
export interface Frac {
  n: bigint;
  d: bigint;
}
const abs = (x: bigint) => (x < 0n ? -x : x);
const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? (a === 0n ? 1n : abs(a)) : gcd(b, a % b));
const norm = (f: Frac): Frac => {
  const g = gcd(abs(f.n), f.d);
  return { n: f.n / g, d: f.d / g };
};
const add = (a: Frac, b: Frac): Frac => norm({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
const mul = (a: Frac, b: Frac): Frac => norm({ n: a.n * b.n, d: a.d * b.d });

export type Rounding = "HALF_UP_TO_PAISA" | "HALF_EVEN_TO_PAISA" | "TRUNCATE_TO_PAISA";

/** A fraction of paise to whole paise by a roundingRule. */
export function toPaise(f: Frac, rule: Rounding): bigint {
  const sign = f.n < 0n ? -1n : 1n;
  const n = abs(f.n);
  const q = n / f.d;
  const r = n % f.d;
  let out = q;
  if (rule === "HALF_UP_TO_PAISA" && 2n * r >= f.d) out = q + 1n;
  if (rule === "HALF_EVEN_TO_PAISA" && (2n * r > f.d || (2n * r === f.d && q % 2n === 1n))) out = q + 1n;
  return sign * out;
}

/** "541216.04" → 54121604n. Money in the spec has at most two decimals. */
export function paiseOf(amount: string): bigint {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(amount);
  if (!m) throw new Error(`not a money amount: ${amount}`);
  const v = BigInt(m[2]!) * 100n + BigInt((m[3] ?? "").padEnd(2, "0") || "0");
  return m[1] ? -v : v;
}

export function rupees(paise: bigint): string {
  const s = abs(paise).toString().padStart(3, "0");
  return `${paise < 0n ? "-" : ""}${s.slice(0, -2)}.${s.slice(-2)}`;
}

/** A Rate value ("8.00") as a fraction: "The rate is the Rate value as a fraction (8.00 is 0.08)". */
export function rateOf(value: string): Frac {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!m) throw new Error(`not a rate: ${value}`);
  const decimals = (m[2] ?? "").length;
  return norm({ n: BigInt(m[1]! + (m[2] ?? "")), d: 100n * 10n ** BigInt(decimals) });
}

// ── dates ──────────────────────────────────────────────────────────────────────────────────

/** A calendar date as a day number (days since 1970-01-01, UTC midnight). */
export type Day = number;
const MS = 86_400_000;
export const day = (iso: string): Day => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new Error(`not an ISO date: ${iso}`);
  return Date.parse(`${iso}T00:00:00Z`) / MS;
};
export const iso = (d: Day): string => new Date(d * MS).toISOString().slice(0, 10);
const ymd = (d: Day) => {
  const t = new Date(d * MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};
const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const monthLength = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** `months` calendar months after `from`; "a day the month lacks rolls back to its last day". */
export function plusMonths(from: Day, months: number): Day {
  const { y, m, d } = ymd(from);
  const total = y * 12 + (m - 1) + months;
  const ty = Math.floor(total / 12);
  const tm = (total % 12) + 1;
  return Date.UTC(ty, tm - 1, Math.min(d, monthLength(ty, tm))) / MS;
}

/** "The maturity date is valueDate plus the tenure: a DAY tenure adds days, and MONTH and YEAR add calendar months." */
export function maturity(valueDate: Day, tenure: { duration: number; unit: string }): Day {
  if (tenure.unit === "DAY") return valueDate + tenure.duration;
  return plusMonths(valueDate, tenure.unit === "YEAR" ? tenure.duration * 12 : tenure.duration);
}

// ── the computation ────────────────────────────────────────────────────────────────────────

const MONTHS_PER_PERIOD: Record<string, number> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUAL: 12 };

/** Step 1: period ends, anchored on valueDate, the last one broken at `until`. */
export function periodEnds(valueDate: Day, until: Day, frequency: string): Day[] {
  const step = MONTHS_PER_PERIOD[frequency];
  if (step === undefined) return [until]; // SIMPLE (and CUMULATIVE payouts): one period
  const ends: Day[] = [];
  for (let k = 1; ; k++) {
    const e = plusMonths(valueDate, k * step);
    if (e >= until) break;
    ends.push(e);
  }
  return [...ends, until];
}

/** Step 2: the day fraction, by dayCountConvention. */
export function dayFraction(start: Day, end: Day, convention: string): Frac {
  if (convention === "ACT_365") return { n: BigInt(end - start), d: 365n };
  if (convention === "ACT_366") return { n: BigInt(end - start), d: 366n };
  if (convention === "ACT_ACT") {
    let f: Frac = { n: 0n, d: 1n };
    let s = start;
    while (s < end) {
      const y = ymd(s).y;
      const nextJan1 = Date.UTC(y + 1, 0, 1) / MS;
      const e = Math.min(end, nextJan1);
      f = add(f, { n: BigInt(e - s), d: leap(y) ? 366n : 365n });
      s = e;
    }
    return f;
  }
  if (convention === "THIRTY_360") {
    const a = ymd(start);
    const b = ymd(end);
    return { n: BigInt(360 * (b.y - a.y) + 30 * (b.m - a.m) + (Math.min(b.d, 30) - Math.min(a.d, 30))), d: 360n };
  }
  throw new Error(`unknown day count ${convention}`);
}

export interface Terms {
  principal: bigint; // paise
  rate: Frac;
  valueDate: Day;
  frequency: string;
  dayCount: string;
  rounding: Rounding;
  payout: string; // CUMULATIVE or a payout frequency
}

export interface Period {
  start: Day;
  end: Day;
  interest: bigint;
}

/** Steps 2–3: each period's interest on the balance it opens with, rounded once; the balance at `until`. */
export function interest(t: Terms, until: Day): { periods: Period[]; total: bigint; balance: bigint } {
  const cumulative = t.payout === "CUMULATIVE";
  let balance = t.principal;
  let start = t.valueDate;
  const periods: Period[] = [];
  for (const end of periodEnds(t.valueDate, until, cumulative ? t.frequency : t.payout)) {
    const due = toPaise(mul(mul({ n: balance, d: 1n }, t.rate), dayFraction(start, end, t.dayCount)), t.rounding);
    periods.push({ start, end, interest: due });
    if (cumulative) balance += due;
    start = end;
  }
  return { periods, total: periods.reduce((s, p) => s + p.interest, 0n), balance };
}

/** Step 4: effectiveYield, as a percentage string to two decimals HALF_UP. */
export function effectiveYield(rate: Frac, frequency: string, payout: string): string {
  const perYear = MONTHS_PER_PERIOD[frequency] ? 12 / MONTHS_PER_PERIOD[frequency]! : 0;
  let y: Frac = rate;
  if (payout === "CUMULATIVE" && perYear > 0) {
    const step = add({ n: 1n, d: 1n }, mul(rate, { n: 1n, d: BigInt(perYear) }));
    let p: Frac = { n: 1n, d: 1n };
    for (let i = 0; i < perYear; i++) p = mul(p, step);
    y = add(p, { n: -1n, d: 1n });
  }
  // As a percentage with two decimals: the same rounding as paise, on 100 × 100 × y.
  return rupees(toPaise(mul(y, { n: 10000n, d: 1n }), "HALF_UP_TO_PAISA"));
}

// ── the terms digest ───────────────────────────────────────────────────────────────────────

/** RFC 8785: members sorted by UTF-16 code units (JavaScript's default string order), no whitespace. */
export function canonical(v: Json): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v !== null && typeof v === "object") {
    return `{${Object.keys(v)
      .sort()
      .filter((k) => v[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k]!)}`)
      .join(",")}}`;
  }
  if (typeof v === "number" && !Number.isFinite(v)) throw new Error("RFC 8785 cannot represent a non-finite number");
  return JSON.stringify(v);
}

/** The members TermsDigest step 1 lists, read from the spec's own text. */
export function digestMembers(spec: Spec): string[] {
  const text = String((spec.at("/components/schemas/TermsDigest") as Obj)["description"]);
  const from = text.indexOf("keep exactly these members");
  const to = text.indexOf("Arrays keep");
  if (from < 0 || to < 0) throw new Error("TermsDigest step 1 not found in the spec");
  return [...text.slice(from, to).matchAll(/`([A-Za-z]+)`/g)].map((m) => m[1]!);
}

/** TermsDigest steps 1–4. */
export function termsDigestOf(quote: Obj, members: string[]): string {
  const kept: Obj = {};
  for (const m of members) if (quote[m] !== undefined) kept[m] = quote[m]!;
  return createHash("blake2b512").update(canonical(kept), "utf8").digest("base64");
}
