/**
 * The test clock: the playground issuer's business time, which a scenario can move forward so
 * that a 45-minute quote expiry or a T+2 refund happens at once. It runs at real speed from an
 * offset, so time still passes between steps.
 *
 * Only the issuer's business decisions read it (quote validity, expiry, value dates, previews).
 * Message timestamps and ttl checks stay on real time, so a participant's real-time messages are
 * never rejected as expired because a scenario moved the clock.
 */
export class TestClock {
  private offsetMs = 0;
  private readonly real: () => number;

  constructor(real: () => number = Date.now) {
    this.real = real;
  }

  now(): Date {
    return new Date(this.real() + this.offsetMs);
  }

  /** How far the clock is ahead of real time. */
  get offset(): number {
    return this.offsetMs;
  }

  /** Moves the clock forward (never back: business time does not rewind mid-journey). */
  advance(ms: number): Date {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError("the test clock only moves forward, by a finite number of ms");
    this.offsetMs += ms;
    return this.now();
  }

  /** Back to real time. */
  reset(): Date {
    this.offsetMs = 0;
    return this.now();
  }

  /** Parses an ISO 8601 duration of days, hours, minutes and seconds (PT45M, P2D, P1DT2H). */
  static durationMs(iso: string): number {
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso);
    if (!m || iso === "P" || iso.endsWith("T")) throw new RangeError(`not a supported duration: ${iso}`);
    const [, d, h, min, s] = m;
    return (((Number(d ?? 0) * 24 + Number(h ?? 0)) * 60 + Number(min ?? 0)) * 60 + Number(s ?? 0)) * 1000;
  }
}
