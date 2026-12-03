/**
 * Message time: `context.timestamp` (RFC 3339 with an offset) and `context.ttl` (ISO 8601
 * duration, as the Context schema's pattern admits). A message is valid from its timestamp
 * until timestamp + ttl.
 */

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

export function parseDuration(text: string): Duration {
  const m = DURATION.exec(text);
  if (!m) throw new Error(`not an ISO 8601 duration: ${text}`);
  const n = (i: number) => (m[i] === undefined ? 0 : Number(m[i]));
  return { years: n(1), months: n(2), weeks: n(3), days: n(4), hours: n(5), minutes: n(6), seconds: n(7) };
}

/** Adds a duration: years and months on the calendar (UTC), the rest as elapsed time. */
export function addDuration(at: Date, d: Duration): Date {
  const out = new Date(at.getTime());
  if (d.years || d.months) out.setUTCMonth(out.getUTCMonth() + d.years * 12 + d.months);
  const ms = (((d.weeks * 7 + d.days) * 24 + d.hours) * 60 + d.minutes) * 60_000 + d.seconds * 1000;
  return new Date(out.getTime() + ms);
}

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export function parseTimestamp(text: string): Date {
  if (!RFC3339.test(text)) throw new Error(`not an RFC 3339 timestamp with offset: ${text}`);
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid timestamp: ${text}`);
  return d;
}

/** Formats an instant in IST (+05:30), millisecond precision, as the spec's examples do. */
export function istTimestamp(at: Date = new Date()): string {
  const shifted = new Date(at.getTime() + 330 * 60_000);
  return shifted.toISOString().replace("Z", "+05:30");
}

export type Validity = { ok: true; expiresAt: Date } | { ok: false; reason: "NOT_YET_VALID" | "EXPIRED" | "MALFORMED"; detail: string };

/** Whether a message with this timestamp and ttl is valid at `now`, with `skewMs` tolerance on its start. */
export function messageValidity(timestamp: string, ttl: string, now: Date = new Date(), skewMs = 30_000): Validity {
  let start: Date;
  let end: Date;
  try {
    start = parseTimestamp(timestamp);
    end = addDuration(start, parseDuration(ttl));
  } catch (e) {
    return { ok: false, reason: "MALFORMED", detail: (e as Error).message };
  }
  if (start.getTime() > now.getTime() + skewMs) return { ok: false, reason: "NOT_YET_VALID", detail: `timestamp ${timestamp} is in the future` };
  if (now.getTime() > end.getTime()) return { ok: false, reason: "EXPIRED", detail: `valid until ${end.toISOString()} (timestamp ${timestamp} + ttl ${ttl})` };
  return { ok: true, expiresAt: end };
}
