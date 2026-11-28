/**
 * Calendar dates, as the spec's `Date` (ISO 8601, `YYYY-MM-DD`): no time, no zone. Interest
 * counts days between dates, so nothing here touches a clock.
 */
export interface CivilDate {
  y: number;
  m: number; // 1–12
  d: number; // 1–31
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDate(text: string): CivilDate {
  const m = ISO.exec(text);
  if (!m) throw new RangeError(`not an ISO date: ${text}`);
  const date = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  if (date.m < 1 || date.m > 12 || date.d < 1 || date.d > daysInMonth(date.y, date.m)) throw new RangeError(`no such date: ${text}`);
  return date;
}

export function formatDate(d: CivilDate): string {
  return `${String(d.y).padStart(4, "0")}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
}

export const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

export function daysInMonth(y: number, m: number): number {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}

/** Days since 1970-01-01. */
function ordinal(d: CivilDate): number {
  return Math.round(Date.UTC(d.y, d.m - 1, d.d) / 86_400_000);
}

export function daysBetween(start: CivilDate, end: CivilDate): number {
  return ordinal(end) - ordinal(start);
}

export function compareDates(a: CivilDate, b: CivilDate): number {
  return ordinal(a) - ordinal(b);
}

export function addDays(d: CivilDate, n: number): CivilDate {
  const t = new Date(Date.UTC(d.y, d.m - 1, d.d) + n * 86_400_000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** `months` calendar months after `d`; a day the target month lacks rolls back to its last day (Compounding). */
export function addMonths(d: CivilDate, months: number): CivilDate {
  const index = d.m - 1 + months;
  const y = d.y + Math.floor(index / 12);
  const m = (((index % 12) + 12) % 12) + 1;
  return { y, m, d: Math.min(d.d, daysInMonth(y, m)) };
}

export type TenureUnit = "DAY" | "MONTH" | "YEAR";

/** "The maturity date is valueDate plus the tenure: a DAY tenure adds days, and MONTH and YEAR add calendar months by the same roll-back rule." */
export function addTenure(d: CivilDate, duration: number, unit: TenureUnit): CivilDate {
  if (unit === "DAY") return addDays(d, duration);
  return addMonths(d, duration * (unit === "YEAR" ? 12 : 1));
}
