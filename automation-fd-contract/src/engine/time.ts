/**
 * Clock arithmetic for drafted messages. Timestamps are written in IST (`+05:30`), as the spec's
 * worked examples are; any RFC 3339 offset is equally valid on the wire. Dates are calendar
 * dates in IST.
 */

const IST_OFFSET_MS = 330 * 60 * 1000;
const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** `2026-09-17T10:18:31.180+05:30`. */
export function istTimestamp(at: Date): string {
  const t = new Date(at.getTime() + IST_OFFSET_MS);
  return (
    `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}` +
    `T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}.${pad(t.getUTCMilliseconds(), 3)}+05:30`
  );
}

/** The IST calendar date of an instant: `2026-09-17`. */
export function istDate(at: Date): string {
  return istTimestamp(at).slice(0, 10);
}

const DURATION = /^P(?!$)(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

export interface Duration {
  years: number;
  months: number;
  weeks: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

/** Parses an ISO 8601 duration (`PT45M`, `P2D`, `PT30S`). Throws on anything else. */
export function parseDuration(text: string): Duration {
  const m = DURATION.exec(text);
  if (!m) throw new RangeError(`${JSON.stringify(text)} is not an ISO 8601 duration`);
  const n = (i: number) => Number(m[i] ?? 0);
  return { years: n(1), months: n(2), weeks: n(3), days: n(4), hours: n(5), minutes: n(6), seconds: n(7) };
}

/** The duration in milliseconds, for durations with no calendar part (no years or months). */
export function durationMs(text: string): number {
  const d = parseDuration(text);
  if (d.years || d.months) throw new RangeError(`${text} has a calendar part; it has no fixed length`);
  return ((((d.weeks * 7 + d.days) * 24 + d.hours) * 60 + d.minutes) * 60 + d.seconds) * 1000;
}

/** `at` plus a duration. Years and months are calendar months (a day the month lacks rolls back); the rest is exact. */
export function addDuration(at: Date, text: string): Date {
  const d = parseDuration(text);
  const months = d.years * 12 + d.months;
  let base = at;
  if (months) {
    const t = new Date(at.getTime());
    const day = t.getUTCDate();
    t.setUTCDate(1);
    t.setUTCMonth(t.getUTCMonth() + months);
    const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    t.setUTCDate(Math.min(day, last));
    base = t;
  }
  return new Date(base.getTime() + durationMs(`P${d.weeks ? `${d.weeks}W` : ""}${d.days}DT${d.hours}H${d.minutes}M${d.seconds}S`));
}

function utcDate(date: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new RangeError(`${date} is not a calendar date`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function formatDate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** A calendar date plus whole days. */
export function addDays(date: string, days: number): string {
  const d = utcDate(date);
  d.setUTCDate(d.getUTCDate() + days);
  return formatDate(d);
}

/**
 * A calendar date plus a `Tenure`, by the spec's rule (`Compounding`): a `DAY` tenure adds days;
 * `MONTH` and `YEAR` add calendar months, and a day the target month lacks rolls back to its last
 * day (31 January + 1 month = 28 or 29 February).
 */
export function addTenure(date: string, tenure: { duration: number; unit: string }): string {
  if (tenure.unit === "DAY") return addDays(date, tenure.duration);
  const months = tenure.unit === "YEAR" ? tenure.duration * 12 : tenure.duration;
  const d = utcDate(date);
  const day = d.getUTCDate();
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return formatDate(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, last))));
}

/** The Indian financial year a date falls in: `2026-27` for 18 September 2026. */
export function financialYear(date: string): string {
  const d = utcDate(date);
  const start = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return `${start}-${pad((start + 1) % 100)}`;
}

/** Whole years between two calendar dates (age on a date). */
export function yearsBetween(from: string, to: string): number {
  const a = utcDate(from);
  const b = utcDate(to);
  let years = b.getUTCFullYear() - a.getUTCFullYear();
  if (b.getUTCMonth() < a.getUTCMonth() || (b.getUTCMonth() === a.getUTCMonth() && b.getUTCDate() < a.getUTCDate())) years--;
  return years;
}
