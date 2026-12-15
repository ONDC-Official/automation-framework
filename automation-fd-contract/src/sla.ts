/**
 * Certification (M7): SLA scoring.
 *
 * The route table carries each operation's `x-fd-sla` as free text. `parseSla` reads every form
 * the spec uses (0.1.4):
 *
 * | Form | Example | Read as |
 * | --- | --- | --- |
 * | percentile latency | `P95 ≤ 2s` | `latency`, P95, 2000 ms |
 * | labelled response time | `Response: 3 seconds.` | `latency`, P95 assumed, 3000 ms |
 * | bare duration, async request | `30 seconds` | `callback` deadline, 30000 ms |
 * | bare business days, async request | `1 business day` | `callback` deadline, 1 business day |
 * | named callback | `on_nominee_register: 30 seconds (proposed — …)` | `callback`, proposed |
 * | acknowledgement | `Acknowledgement: 1 business day.` | `callback` deadline |
 * | state window | `24 hours (state PARTY_PENDING, obliged party A-01)` | `state-window` |
 * | issuer-declared window | `Issuer-declared, ≤ 48 hours (state KYC_PENDING)` | `state-window`, at most 48 h |
 * | named obligation | `Refund initiation where funds were realised: T+2 business days` | `obligation` |
 * | same business day | `Emission: same business day.` | `obligation`, 0 business days |
 * | published per category | `Resolution: per category, published.` | `obligation`, published |
 * | quote validity | `Minimum quote validity: 30 minutes (D-12).` | `quote-validity`, at least 30 min |
 *
 * A text it cannot read is an error, never a guess: certification fails closed.
 *
 * `scoreSla` scores SYNC answer times by the **nearest-rank** percentile: sort the n samples
 * ascending and take the ⌈P/100 · n⌉-th (1-based). The P95 of 20 samples is the 19th smallest:
 * an observed value, never an interpolation. Fewer than `minSamples` (default 20) is
 * `INSUFFICIENT_SAMPLES`, which is not a pass.
 *
 * `scoreCallbackDeadlines` checks each callback against its request's declared deadline, or
 * against the request's `context.ttl` when the route declares none.
 */
import { durationMs } from "./engine/time.js";
import type { FdRoute, FdRouteTable, RouteIndex, RouteMode, RouteRole } from "./routes.js";

export class SlaError extends Error {
  override name = "SlaError";
}

export type SlaClauseKind = "latency" | "callback" | "state-window" | "obligation" | "quote-validity" | "deadline";

/** One sentence of an `x-fd-sla`. */
export interface SlaClause {
  kind: SlaClauseKind;
  /** The sentence it was read from. */
  text: string;
  /** The text before the colon: `Response`, `Acknowledgement`, `on_nominee_register`, `Refund initiation where funds were realised`… */
  label?: string;
  /** `latency`: the percentile (95). */
  percentile?: number;
  /** `latency`: the limit. `quote-validity`: the minimum. A duration deadline. */
  limitMs?: number;
  /** A business-day deadline; 0 is "the same business day". */
  businessDays?: number;
  /** An issuer-declared window's ceiling. */
  maxMs?: number;
  issuerDeclared?: boolean;
  /** "per category, published": the figure is published elsewhere, not here. */
  published?: boolean;
  /** `state-window`: the application state the window applies to. */
  state?: string;
  obligedParty?: string;
  /** "proposed … sign-off required". */
  proposed?: boolean;
  /** A decision reference in the text, such as `D-12`. */
  reference?: string;
  /** `callback`: the callback the clause names, when it names one. */
  callback?: string;
  /** What the reading assumed, when the text leaves it open. */
  assumed?: string;
}

export interface ParsedSla {
  text: string;
  clauses: SlaClause[];
}

const LE = String.raw`(?:≤|<=)`;
const DURATION = /^(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|h|hrs?|hours?)$/i;

function unitMs(unit: string): number {
  const u = unit.toLowerCase();
  if (u === "ms" || u.startsWith("milli")) return 1;
  if (u.startsWith("s")) return 1000;
  if (u.startsWith("m")) return 60_000;
  return 3_600_000;
}

/** `2s`, `3 seconds`, `30 minutes`, `24 hours` → milliseconds; undefined for anything else. */
function durationText(text: string): number | undefined {
  const m = DURATION.exec(text.trim());
  if (!m?.[1] || !m[2]) return undefined;
  return Math.round(Number(m[1]) * unitMs(m[2]));
}

/** `1 business day`, `T+2 business days`, `same business day` (0); undefined for anything else. */
function businessDayText(text: string): number | undefined {
  const t = text.trim();
  if (/^same business day$/i.test(t)) return 0;
  const m = /^(?:T\s*\+\s*)?(\d+)\s+business\s+days?$/i.exec(t);
  return m?.[1] ? Number(m[1]) : undefined;
}

/** Splits at a full stop followed by a space and a capital letter, or at the end. */
function sentences(text: string): string[] {
  return text
    .split(/\.\s+(?=[A-Z])/)
    .map((s) => s.trim().replace(/\.$/, "").trim())
    .filter((s) => s.length > 0);
}

/**
 * Reads one `x-fd-sla` text. `mode` is the route's: a bare deadline is the callback's on an
 * asynchronous request, and the answer time on a SYNC one. Throws `SlaError` on any sentence
 * it cannot read.
 */
export function parseSla(text: string, mode?: RouteMode): ParsedSla {
  if (typeof text !== "string" || text.trim().length === 0) throw new SlaError("an SLA text is empty");
  const clauses = sentences(text).map((sentence) => parseSentence(text, sentence, mode));
  return { text, clauses };
}

function parseSentence(whole: string, sentence: string, mode: RouteMode | undefined): SlaClause {
  const fail = (why: string): never => {
    throw new SlaError(`cannot read the SLA ${JSON.stringify(whole)}: ${JSON.stringify(sentence)} ${why}`);
  };
  let body = sentence;
  let note: string | undefined;
  const paren = /^(.*?)\s*\(([^()]*)\)$/.exec(body);
  if (paren?.[1] !== undefined && paren[2] !== undefined) {
    body = paren[1];
    note = paren[2];
  }
  let label: string | undefined;
  const labelled = /^([^:]+):\s*(.+)$/.exec(body);
  if (labelled?.[1] && labelled[2]) {
    label = labelled[1].trim();
    body = labelled[2].trim();
  }

  const clause: SlaClause = { kind: "deadline", text: sentence };
  if (label !== undefined) clause.label = label;
  if (note !== undefined) {
    if (/\bproposed\b/i.test(note)) clause.proposed = true;
    const state = /\bstate ([A-Z][A-Z0-9_]*)/.exec(note);
    if (state?.[1]) clause.state = state[1];
    const obliged = /\bobliged party ([A-Z]-\d+)/i.exec(note);
    if (obliged?.[1]) clause.obligedParty = obliged[1];
    const reference = /\b(D-\d+)\b/.exec(note);
    if (reference?.[1]) clause.reference = reference[1];
  }

  // The figure.
  const latency = new RegExp(`^P(\\d{1,2}(?:\\.\\d+)?)\\s*${LE}\\s*(.+)$`, "i").exec(body);
  const declared = new RegExp(`^issuer-declared(?:,\\s*${LE}\\s*(.+))?$`, "i").exec(body);
  if (latency?.[1] && latency[2]) {
    const ms = durationText(latency[2]);
    if (ms === undefined) fail(`has no duration after P${latency[1]}`);
    clause.kind = "latency";
    clause.percentile = Number(latency[1]);
    clause.limitMs = ms as number;
    return clause;
  } else if (declared) {
    clause.issuerDeclared = true;
    if (declared[1] !== undefined) {
      const max = durationText(declared[1]);
      if (max === undefined) fail("has an issuer-declared ceiling that is not a duration");
      clause.maxMs = max as number;
    }
  } else if (/^(?:per [a-z ]+,\s*)?published$/i.test(body)) {
    clause.published = true;
  } else {
    const ms = durationText(body);
    const days = ms === undefined ? businessDayText(body) : undefined;
    if (ms !== undefined) clause.limitMs = ms;
    else if (days !== undefined) clause.businessDays = days;
    else fail("is not a duration, a business-day count, a percentile, an issuer-declared window or a published figure");
  }

  // What it is a figure of.
  if (label !== undefined && /^on_[a-z0-9_]+$/.test(label)) {
    clause.kind = "callback";
    clause.callback = label;
  } else if (label !== undefined && /^acknowledge?ment$/i.test(label)) {
    clause.kind = "callback";
  } else if (label !== undefined && /^response$/i.test(label)) {
    if (clause.limitMs === undefined) fail("is a response time without a duration");
    clause.kind = "latency";
    clause.percentile = 95;
    clause.assumed = "a response time is scored as P95, as servicing_request_preview's SLA reads 'P95 ≤ 3s … as for quotes'";
  } else if (label !== undefined && /^minimum quote validity$/i.test(label)) {
    if (clause.limitMs === undefined) fail("is a quote validity without a duration");
    clause.kind = "quote-validity";
  } else if (label !== undefined) {
    clause.kind = "obligation";
  } else if (clause.state !== undefined || clause.issuerDeclared) {
    clause.kind = "state-window";
  } else if (mode === "ASYNC_ACK_CALLBACK") {
    clause.kind = "callback";
  } else if (mode === "SYNC") {
    if (clause.limitMs === undefined) fail("is a SYNC answer time without a duration");
    clause.kind = "latency";
    clause.percentile = 95;
    clause.assumed = "a bare answer time is scored as P95";
  }
  return clause;
}

export type RouteSource = RouteIndex | FdRouteTable | readonly FdRoute[];

function routeList(source: RouteSource): readonly FdRoute[] {
  return Array.isArray(source) ? source : (source as { routes: readonly FdRoute[] }).routes;
}

/**
 * Every route's parsed SLA, by action. Fails closed: throws `SlaError` listing every text it
 * cannot read, a callback clause naming another callback or sitting on a route that has none,
 * and a latency clause on a route that is not SYNC.
 */
export function routeSlas(source: RouteSource): Map<string, ParsedSla> {
  const out = new Map<string, ParsedSla>();
  const problems: string[] = [];
  for (const route of routeList(source)) {
    if (route.sla === null) continue;
    let parsed: ParsedSla;
    try {
      parsed = parseSla(route.sla, route.mode);
    } catch (e) {
      problems.push(`${route.action}: ${(e as Error).message}`);
      continue;
    }
    for (const c of parsed.clauses) {
      if (c.kind === "callback" && route.callback === null) problems.push(`${route.action}: ${JSON.stringify(c.text)} is a callback deadline, but the route has no callback`);
      if (c.kind === "callback" && c.callback !== undefined && c.callback !== route.callback) problems.push(`${route.action}: ${JSON.stringify(c.text)} names ${c.callback}, but its callback is ${String(route.callback)}`);
      if (c.kind === "latency" && route.mode !== "SYNC") problems.push(`${route.action}: ${JSON.stringify(c.text)} is an answer time on a ${route.mode} route`);
    }
    out.set(route.action, parsed);
  }
  if (problems.length > 0) throw new SlaError(`the route table's SLAs cannot be scored:\n  - ${problems.join("\n  - ")}`);
  return out;
}

/**
 * The nearest-rank percentile: the ⌈P/100 · n⌉-th smallest value (1-based). Always one of
 * the values. Throws on an empty list or a percentile outside (0, 100].
 */
export function nearestRank(values: readonly number[], percentile: number): number {
  if (values.length === 0) throw new SlaError("no values to take a percentile of");
  if (!(percentile > 0 && percentile <= 100)) throw new SlaError(`percentile ${percentile} is not in (0, 100]`);
  const sorted = [...values].sort((x, y) => x - y);
  const rank = Math.max(1, Math.ceil((percentile * sorted.length) / 100 - 1e-9));
  return sorted[rank - 1] as number;
}

export const DEFAULT_MIN_SAMPLES = 20;

export interface SlaSample {
  action: string;
  /** The answer time in milliseconds. */
  ms: number;
}

export type SlaVerdict = "PASS" | "FAIL" | "INSUFFICIENT_SAMPLES" | "NO_SLA";

export interface SlaScore {
  action: string;
  n: number;
  /** Nearest-rank P95 of the samples; null with none. */
  p95: number | null;
  /** The declared limit; null when the route declares no answer time (`NO_SLA`). */
  limitMs: number | null;
  verdict: SlaVerdict;
  /** The declared percentile (95 for every SLA in 0.1.4). */
  percentile: number | null;
  /** The samples' value at the declared percentile — what `verdict` compares with `limitMs`. */
  observedMs: number | null;
  /** The SLA is marked proposed (issuer sign-off required). */
  proposed: boolean;
  sla: string | null;
}

export interface ScoreSlaOptions {
  /** Fewer samples than this is INSUFFICIENT_SAMPLES. Default 20. */
  minSamples?: number;
  /** Score only the routes this role answers (the participant under test). */
  callee?: RouteRole;
  /** Score only these actions (for example a certification plan's). */
  actions?: readonly string[];
}

/**
 * Scores SYNC answer times against the route table's SLAs: one row per SYNC route (within
 * `callee` and `actions`) that declares an answer time, samples or not, and one `NO_SLA` row per
 * other SYNC route that has samples. Samples of other routes are not scored (no answer-time SLA
 * binds an acknowledgement). Throws `SlaError` for a sample of an unknown action or with a time
 * that is not a finite, non-negative number.
 */
export function scoreSla(samples: readonly SlaSample[], routes: RouteSource, opts: ScoreSlaOptions = {}): SlaScore[] {
  const minSamples = opts.minSamples ?? DEFAULT_MIN_SAMPLES;
  if (!Number.isInteger(minSamples) || minSamples < 1) throw new SlaError(`minSamples ${minSamples} is not a positive integer`);
  const list = routeList(routes);
  const byAction = new Map(list.map((r) => [r.action, r] as const));
  const slas = routeSlas(list);

  const times = new Map<string, number[]>();
  for (const sample of samples) {
    if (!byAction.has(sample.action)) throw new SlaError(`a sample names ${JSON.stringify(sample.action)}, which is not in the route table`);
    if (typeof sample.ms !== "number" || !Number.isFinite(sample.ms) || sample.ms < 0) throw new SlaError(`a ${sample.action} sample has time ${String(sample.ms)}, not a finite, non-negative number of milliseconds`);
    times.set(sample.action, [...(times.get(sample.action) ?? []), sample.ms]);
  }

  const wanted = (r: FdRoute) => r.mode === "SYNC" && (opts.callee === undefined || r.callee === opts.callee) && (opts.actions === undefined || opts.actions.includes(r.action));
  const rows: SlaScore[] = [];
  for (const route of list) {
    if (!wanted(route)) continue;
    const clause = slas.get(route.action)?.clauses.find((c) => c.kind === "latency");
    const values = times.get(route.action) ?? [];
    if (!clause && values.length === 0) continue;
    const p95 = values.length > 0 ? nearestRank(values, 95) : null;
    if (!clause || clause.limitMs === undefined || clause.percentile === undefined) {
      rows.push({ action: route.action, n: values.length, p95, limitMs: null, verdict: "NO_SLA", percentile: null, observedMs: null, proposed: false, sla: route.sla });
      continue;
    }
    const observed = values.length > 0 ? nearestRank(values, clause.percentile) : null;
    const verdict: SlaVerdict = values.length < minSamples ? "INSUFFICIENT_SAMPLES" : (observed as number) <= clause.limitMs ? "PASS" : "FAIL";
    rows.push({
      action: route.action,
      n: values.length,
      p95,
      limitMs: clause.limitMs,
      verdict,
      percentile: clause.percentile,
      observedMs: observed,
      proposed: clause.proposed === true,
      sla: route.sla,
    });
  }
  return rows.sort((x, y) => (x.action < y.action ? -1 : x.action > y.action ? 1 : 0));
}

/** True when every scored SLA passed. `INSUFFICIENT_SAMPLES` and `FAIL` fail; `NO_SLA` rows bind nothing. */
export function slaCertifiable(scores: readonly SlaScore[]): boolean {
  return scores.every((s) => s.verdict === "PASS" || s.verdict === "NO_SLA");
}

/** Which days are business days, in a fixed UTC offset. */
export interface BusinessCalendar {
  /** The calendar's offset from UTC, in minutes (IST: 330). */
  utcOffsetMinutes: number;
  /** `date` is `YYYY-MM-DD` in the calendar's offset. */
  isBusinessDay(date: string): boolean;
}

/** Monday to Friday, less `holidays` (`YYYY-MM-DD`), at a fixed offset (default IST, +05:30). */
export function weekdayCalendar(opts: { utcOffsetMinutes?: number; holidays?: readonly string[] } = {}): BusinessCalendar {
  const holidays = new Set(opts.holidays ?? []);
  return {
    utcOffsetMinutes: opts.utcOffsetMinutes ?? 330,
    isBusinessDay(date) {
      const day = new Date(`${date}T00:00:00Z`).getUTCDay();
      return day !== 0 && day !== 6 && !holidays.has(date);
    },
  };
}

const DAY_MS = 86_400_000;

/** The end (exclusive) of the Nth business day after the request's business day, as epoch ms. */
function businessDeadline(requestAt: number, days: number, calendar: BusinessCalendar): number {
  const offset = calendar.utcOffsetMinutes * 60_000;
  let dayStart = Math.floor((requestAt + offset) / DAY_MS) * DAY_MS; // local midnight, in shifted ms
  const isBusiness = (start: number) => calendar.isBusinessDay(new Date(start).toISOString().slice(0, 10));
  let guard = 0;
  while (!isBusiness(dayStart)) {
    dayStart += DAY_MS;
    if (++guard > 366) throw new SlaError("the business calendar has no business day within a year");
  }
  for (let left = days; left > 0; ) {
    dayStart += DAY_MS;
    if (isBusiness(dayStart)) left--;
    if (++guard > 366 * 4) throw new SlaError("the business calendar has too few business days");
  }
  return dayStart + DAY_MS - offset;
}

/**
 * The end (exclusive, epoch ms) of the Nth business day after the business day of `at`: the
 * latest moment a "T+N business days" obligation counted from `at` is still met. Default
 * calendar: Monday to Friday in IST, no holidays.
 */
export function businessDayDeadline(at: Date | number, days: number, calendar: BusinessCalendar = weekdayCalendar()): number {
  if (!Number.isInteger(days) || days < 0) throw new SlaError(`${days} is not a whole number of business days`);
  return businessDeadline(typeof at === "number" ? at : at.getTime(), days, calendar);
}

export type CallbackRequest = string | { action?: string; ttl?: string; context?: { action?: string; ttl?: string; [key: string]: unknown }; [key: string]: unknown };

export interface CallbackPair {
  /** The request: its action, or its body (`context.action` and `context.ttl` are read), or `{ action, ttl }`. */
  request: CallbackRequest;
  requestAt: string | number | Date;
  /** When the callback arrived; absent or null when it never did. */
  callbackAt?: string | number | Date | null;
}

export type DeadlineVerdict = "PASS" | "FAIL" | "NO_DEADLINE" | "NEEDS_CALENDAR";

export interface CallbackDeadlineScore {
  request: string;
  callback: string;
  requestAt: string;
  callbackAt: string | null;
  elapsedMs: number | null;
  /** The deadline applied: the route's SLA, or the request's ttl. Null: none (`NO_DEADLINE`). */
  deadline: { source: "sla" | "ttl"; text: string; ms?: number; businessDays?: number; proposed?: boolean } | null;
  verdict: DeadlineVerdict;
  detail: string;
}

export interface ScoreCallbackOptions {
  /** For business-day deadlines. Without one, a callback is scored only when it came within N × 24 hours, which is inside any calendar's N business days; otherwise NEEDS_CALENDAR. */
  calendar?: BusinessCalendar;
}

function instant(value: string | number | Date, what: string): number {
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) throw new SlaError(`${what} ${JSON.stringify(value)} is not a time`);
  return ms;
}

/**
 * Checks that each callback arrived within its declared deadline: the route's SLA (a
 * `callback` clause), or, where the route declares none, the request's `context.ttl`. A
 * missing callback fails. Throws `SlaError` for a request that is not an asynchronous route with
 * a callback, or a time that cannot be read.
 *
 * A business-day deadline ends with the Nth business day after the request's business day (the
 * request's own day, or the next business day when it falls on another), in the calendar's offset.
 */
export function scoreCallbackDeadlines(pairs: readonly CallbackPair[], routes: RouteSource, opts: ScoreCallbackOptions = {}): CallbackDeadlineScore[] {
  const list = routeList(routes);
  const byAction = new Map(list.map((r) => [r.action, r] as const));
  const slas = routeSlas(list);
  return pairs.map((pair) => {
    const req = pair.request;
    const action = typeof req === "string" ? req : (req.action ?? req.context?.action);
    if (typeof action !== "string") throw new SlaError("a pair's request names no action");
    const route = byAction.get(action);
    if (!route) throw new SlaError(`${action} is not in the route table`);
    if (route.kind !== "request" || route.callback === null) throw new SlaError(`${action} is not an asynchronous request with a callback`);
    const ttl = typeof req === "string" ? undefined : (req.ttl ?? req.context?.ttl);

    const requestAt = instant(pair.requestAt, `${action} requestAt`);
    const callbackAt = pair.callbackAt === undefined || pair.callbackAt === null ? null : instant(pair.callbackAt, `${route.callback} callbackAt`);
    const elapsedMs = callbackAt === null ? null : callbackAt - requestAt;
    const base = {
      request: action,
      callback: route.callback,
      requestAt: new Date(requestAt).toISOString(),
      callbackAt: callbackAt === null ? null : new Date(callbackAt).toISOString(),
      elapsedMs,
    };

    let deadline: CallbackDeadlineScore["deadline"] = null;
    const clause = slas.get(action)?.clauses.find((c) => c.kind === "callback" && (c.limitMs !== undefined || c.businessDays !== undefined));
    if (clause) {
      deadline = { source: "sla", text: clause.text };
      if (clause.limitMs !== undefined) deadline.ms = clause.limitMs;
      if (clause.businessDays !== undefined) deadline.businessDays = clause.businessDays;
      if (clause.proposed) deadline.proposed = true;
    } else if (typeof ttl === "string") {
      let ms: number | undefined;
      try {
        ms = durationMs(ttl);
      } catch {
        return { ...base, deadline: null, verdict: "NO_DEADLINE", detail: `the route declares no callback deadline, and the request's ttl ${JSON.stringify(ttl)} is not a fixed ISO 8601 duration` };
      }
      deadline = { source: "ttl", text: ttl, ms };
    }
    if (deadline === null) return { ...base, deadline, verdict: "NO_DEADLINE", detail: "the route declares no callback deadline and the request carries no ttl" };

    const within = deadline.ms !== undefined ? `${deadline.ms} ms` : `${deadline.businessDays} business day(s)`;
    if (callbackAt === null || elapsedMs === null) return { ...base, deadline, verdict: "FAIL", detail: `no ${route.callback} arrived (due within ${within})` };
    if (elapsedMs < 0) return { ...base, deadline, verdict: "FAIL", detail: `${route.callback} is timed before its request` };
    if (deadline.ms !== undefined) {
      return { ...base, deadline, verdict: elapsedMs <= deadline.ms ? "PASS" : "FAIL", detail: `${elapsedMs} ms against ${within}` };
    }
    const days = deadline.businessDays as number;
    if (opts.calendar) {
      const due = businessDeadline(requestAt, days, opts.calendar);
      return { ...base, deadline, verdict: callbackAt < due ? "PASS" : "FAIL", detail: `due before ${new Date(due).toISOString()}` };
    }
    if (elapsedMs <= days * DAY_MS) return { ...base, deadline, verdict: "PASS", detail: `${elapsedMs} ms, inside ${days} × 24 hours and so inside ${within} on any calendar` };
    return { ...base, deadline, verdict: "NEEDS_CALENDAR", detail: `${elapsedMs} ms against ${within}: a business calendar is needed to decide` };
  });
}

/** True when every callback met its deadline. `NO_DEADLINE` and `NEEDS_CALENDAR` fail. */
export function deadlinesCertifiable(scores: readonly CallbackDeadlineScore[]): boolean {
  return scores.every((s) => s.verdict === "PASS");
}
