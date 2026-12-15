import { describe, expect, it } from "vitest";
import {
  DEFAULT_MIN_SAMPLES,
  SlaError,
  deadlinesCertifiable,
  nearestRank,
  parseSla,
  routeSlas,
  scoreCallbackDeadlines,
  scoreSla,
  slaCertifiable,
  weekdayCalendar,
  type FdRoute,
  type SlaSample,
} from "../src/index.js";
import { ROUTES, TABLE } from "./helpers.js";

const range = (n: number, from = 1) => Array.from({ length: n }, (_, i) => i + from);
const samples = (action: string, values: number[]): SlaSample[] => values.map((ms) => ({ action, ms }));

function withSla(action: string, sla: string | null): FdRoute[] {
  return TABLE.routes.map((r) => (r.action === action ? { ...r, sla } : r));
}

describe("parseSla: every form in the spec", () => {
  it("reads every x-fd-sla in the route table", () => {
    const slas = routeSlas(TABLE);
    expect(slas.size).toBe(TABLE.routes.filter((r) => r.sla !== null).length);
    expect(slas.size).toBe(16);
    const kinds = Object.fromEntries([...slas].map(([action, p]) => [action, p.clauses.map((c) => c.kind)]));
    expect(kinds).toEqual({
      application_cancel: ["obligation"],
      application_read: ["latency"],
      consent_withdraw: ["callback"],
      deposit_read: ["latency"],
      discovery_schemes_query: ["latency"],
      eligibility_check: ["callback"],
      grievance_raise: ["callback", "obligation"],
      kyc_initiate: ["state-window"],
      kyc_status_read: ["latency"],
      nominee_register: ["callback"],
      on_deposit_booked: ["obligation", "obligation"],
      on_lifecycle_event: ["obligation", "obligation"],
      party_submit: ["state-window"],
      quote_request: ["latency", "quote-validity"],
      servicing_request_create: ["callback", "obligation"],
      servicing_request_preview: ["latency"],
    });
  });

  it("reads a percentile latency: P95 ≤ 2s", () => {
    expect(parseSla("P95 ≤ 2s").clauses).toEqual([{ kind: "latency", text: "P95 ≤ 2s", percentile: 95, limitMs: 2000 }]);
    expect(parseSla("P95 <= 250ms").clauses[0]).toMatchObject({ kind: "latency", percentile: 95, limitMs: 250 });
    expect(parseSla("P99 ≤ 1.5 seconds").clauses[0]).toMatchObject({ percentile: 99, limitMs: 1500 });
  });

  it("reads a proposed latency", () => {
    expect(parseSla("P95 ≤ 3s (proposed, as for quotes — issuer sign-off required)").clauses[0]).toMatchObject({ kind: "latency", limitMs: 3000, proposed: true });
  });

  it("reads quote_request's response time as P95, and its minimum validity", () => {
    const [response, validity] = parseSla("Response: 3 seconds. Minimum quote validity: 30 minutes (D-12).", "SYNC").clauses;
    expect(response).toMatchObject({ kind: "latency", label: "Response", percentile: 95, limitMs: 3000 });
    expect(response?.assumed).toMatch(/as for quotes/);
    expect(validity).toMatchObject({ kind: "quote-validity", label: "Minimum quote validity", limitMs: 1_800_000, reference: "D-12" });
  });

  it("reads a bare deadline by the route's mode", () => {
    expect(parseSla("30 seconds", "ASYNC_ACK_CALLBACK").clauses[0]).toMatchObject({ kind: "callback", limitMs: 30_000 });
    expect(parseSla("1 business day", "ASYNC_ACK_CALLBACK").clauses[0]).toMatchObject({ kind: "callback", businessDays: 1 });
    expect(parseSla("2 seconds", "SYNC").clauses[0]).toMatchObject({ kind: "latency", percentile: 95, limitMs: 2000 });
    expect(parseSla("30 seconds").clauses[0]).toMatchObject({ kind: "deadline", limitMs: 30_000 });
  });

  it("reads a callback deadline that names its callback, and an acknowledgement", () => {
    expect(parseSla("on_nominee_register: 30 seconds (proposed — no PRD figure; issuer sign-off required)").clauses[0]).toMatchObject({
      kind: "callback",
      callback: "on_nominee_register",
      limitMs: 30_000,
      proposed: true,
    });
    const [ack, resolution] = parseSla("Acknowledgement: 1 business day. Resolution: per category, published.").clauses;
    expect(ack).toMatchObject({ kind: "callback", label: "Acknowledgement", businessDays: 1 });
    expect(resolution).toMatchObject({ kind: "obligation", label: "Resolution", published: true });
  });

  it("reads state windows", () => {
    expect(parseSla("24 hours (state PARTY_PENDING, obliged party A-01)").clauses[0]).toMatchObject({
      kind: "state-window",
      state: "PARTY_PENDING",
      obligedParty: "A-01",
      limitMs: 86_400_000,
    });
    expect(parseSla("Issuer-declared, ≤ 48 hours (state KYC_PENDING)").clauses[0]).toMatchObject({
      kind: "state-window",
      state: "KYC_PENDING",
      issuerDeclared: true,
      maxMs: 172_800_000,
    });
  });

  it("reads named obligations in business days", () => {
    expect(parseSla("Refund initiation where funds were realised: T+2 business days").clauses[0]).toMatchObject({
      kind: "obligation",
      label: "Refund initiation where funds were realised",
      businessDays: 2,
    });
    const [creation, reflection] = parseSla("Deposit creation after funds realised: 1 business day. Portfolio reflection: 1 business day.").clauses;
    expect(creation).toMatchObject({ kind: "obligation", businessDays: 1 });
    expect(reflection).toMatchObject({ kind: "obligation", label: "Portfolio reflection", businessDays: 1 });
    const [emission, byApp] = parseSla("Emission: same business day. Reflection by N-01: 1 business day.").clauses;
    expect(emission).toMatchObject({ label: "Emission", businessDays: 0 });
    expect(byApp).toMatchObject({ label: "Reflection by N-01", businessDays: 1 });
  });

  it("refuses what it cannot read", () => {
    expect(() => parseSla("")).toThrow(SlaError);
    expect(() => parseSla("soon")).toThrow(/cannot read the SLA "soon"/);
    expect(() => parseSla("P95 ≤ quickly")).toThrow(SlaError);
    expect(() => parseSla("Response: published", "SYNC")).toThrow(SlaError);
  });
});

describe("routeSlas", () => {
  it("fails closed on a table it cannot score", () => {
    expect(() => routeSlas(withSla("quote_read", "whenever"))).toThrow(/quote_read: cannot read/);
    expect(() => routeSlas(withSla("nominee_register", "on_party_submit: 30 seconds"))).toThrow(/names on_party_submit, but its callback is on_nominee_register/);
    expect(() => routeSlas(withSla("eligibility_check", "P95 ≤ 2s"))).toThrow(/answer time on a ASYNC_ACK_CALLBACK route/);
    expect(() => routeSlas(withSla("quote_read", "Acknowledgement: 1 business day"))).toThrow(/the route has no callback/);
  });

  it("takes a loaded table, a table or a route list", () => {
    expect([...routeSlas(ROUTES).keys()]).toEqual([...routeSlas(TABLE.routes).keys()]);
  });
});

describe("nearestRank", () => {
  it("takes the ⌈P/100 · n⌉-th smallest value", () => {
    expect(nearestRank(range(20), 95)).toBe(19);
    expect(nearestRank(range(100), 95)).toBe(95);
    expect(nearestRank(range(21), 95)).toBe(20); // ⌈19.95⌉
    expect(nearestRank([40, 10, 30, 20], 50)).toBe(20);
    expect(nearestRank([40, 10, 30, 20], 95)).toBe(40);
    expect(nearestRank([7], 95)).toBe(7);
    expect(nearestRank(range(10), 100)).toBe(10);
  });

  it("refuses an empty list or a percentile out of range", () => {
    expect(() => nearestRank([], 95)).toThrow(SlaError);
    expect(() => nearestRank([1], 0)).toThrow(SlaError);
    expect(() => nearestRank([1], 101)).toThrow(SlaError);
  });
});

describe("scoreSla", () => {
  const issuer = { callee: "DEPOSIT_ISSUER" as const };

  it("passes P95 within the limit over at least 20 samples", () => {
    // application_read: P95 ≤ 2s. One slow answer in 20 is the 5 % P95 allows.
    const values = [...range(19, 100), 9000];
    const [row] = scoreSla(samples("application_read", values), ROUTES, { actions: ["application_read"] });
    expect(row).toEqual({
      action: "application_read",
      n: 20,
      p95: 118,
      limitMs: 2000,
      verdict: "PASS",
      percentile: 95,
      observedMs: 118,
      proposed: false,
      sla: "P95 ≤ 2s",
    });
  });

  it("fails P95 over the limit", () => {
    const values = [...range(18, 100), 2500, 9000];
    const [row] = scoreSla(samples("application_read", values), ROUTES, { actions: ["application_read"] });
    expect(row).toMatchObject({ n: 20, p95: 2500, verdict: "FAIL" });
    expect(slaCertifiable(row ? [row] : [])).toBe(false);
  });

  it("passes exactly at the limit", () => {
    const [row] = scoreSla(samples("application_read", Array(20).fill(2000)), ROUTES, { actions: ["application_read"] });
    expect(row?.verdict).toBe("PASS");
  });

  it("does not pass on fewer than minSamples, however fast", () => {
    expect(DEFAULT_MIN_SAMPLES).toBe(20);
    const [row] = scoreSla(samples("application_read", Array(19).fill(1)), ROUTES, { actions: ["application_read"] });
    expect(row).toMatchObject({ n: 19, p95: 1, verdict: "INSUFFICIENT_SAMPLES" });
    expect(slaCertifiable(row ? [row] : [])).toBe(false);
    const [few] = scoreSla(samples("application_read", Array(5).fill(1)), ROUTES, { actions: ["application_read"], minSamples: 5 });
    expect(few?.verdict).toBe("PASS");
    expect(() => scoreSla([], ROUTES, { minSamples: 0 })).toThrow(SlaError);
  });

  it("lists every SYNC SLA the participant answers, samples or not", () => {
    const rows = scoreSla([], ROUTES, issuer);
    expect(rows.map((r) => r.action)).toEqual(["application_read", "deposit_read", "kyc_status_read", "quote_request", "servicing_request_preview"]);
    for (const row of rows) expect(row).toMatchObject({ n: 0, p95: null, observedMs: null, verdict: "INSUFFICIENT_SAMPLES" });
    expect(slaCertifiable(rows)).toBe(false);
    // The index answers discovery; an investor app answers no SYNC call.
    expect(scoreSla([], ROUTES, { callee: "INDEX" }).map((r) => r.action)).toEqual(["discovery_schemes_query"]);
    expect(scoreSla([], ROUTES, { callee: "INVESTOR_APP" })).toEqual([]);
    expect(scoreSla([], ROUTES).map((r) => r.action)).toContain("discovery_schemes_query");
  });

  it("scores quote_request's response time as P95 ≤ 3s and flags a proposed SLA", () => {
    const rows = scoreSla([...samples("quote_request", Array(20).fill(2900)), ...samples("servicing_request_preview", Array(20).fill(3100))], ROUTES, issuer);
    expect(rows.find((r) => r.action === "quote_request")).toMatchObject({ limitMs: 3000, verdict: "PASS", proposed: false });
    expect(rows.find((r) => r.action === "servicing_request_preview")).toMatchObject({ limitMs: 3000, verdict: "FAIL", proposed: true });
  });

  it("reports a sampled SYNC action with no SLA as NO_SLA, and ignores other routes' samples", () => {
    const rows = scoreSla([...samples("quote_read", [5, 6]), ...samples("application_confirm", [100])], ROUTES, issuer);
    expect(rows.find((r) => r.action === "quote_read")).toEqual({
      action: "quote_read",
      n: 2,
      p95: 6,
      limitMs: null,
      verdict: "NO_SLA",
      percentile: null,
      observedMs: null,
      proposed: false,
      sla: null,
    });
    expect(rows.find((r) => r.action === "application_confirm")).toBeUndefined();
    expect(slaCertifiable(rows.filter((r) => r.verdict === "NO_SLA"))).toBe(true);
  });

  it("refuses samples it cannot place or read", () => {
    expect(() => scoreSla([{ action: "nope", ms: 1 }], ROUTES)).toThrow(/not in the route table/);
    expect(() => scoreSla([{ action: "quote_request", ms: -1 }], ROUTES)).toThrow(SlaError);
    expect(() => scoreSla([{ action: "quote_request", ms: Number.NaN }], ROUTES)).toThrow(SlaError);
  });
});

describe("scoreCallbackDeadlines", () => {
  const at = (iso: string) => iso;

  it("checks a callback against the route's deadline", () => {
    const [ok, late] = scoreCallbackDeadlines(
      [
        { request: "eligibility_check", requestAt: at("2026-10-30T10:00:00Z"), callbackAt: at("2026-10-30T10:00:29Z") },
        { request: "eligibility_check", requestAt: at("2026-10-30T10:00:00Z"), callbackAt: at("2026-10-30T10:00:31Z") },
      ],
      ROUTES,
    );
    expect(ok).toMatchObject({ request: "eligibility_check", callback: "on_eligibility_check", elapsedMs: 29_000, verdict: "PASS", deadline: { source: "sla", text: "30 seconds", ms: 30_000 } });
    expect(late).toMatchObject({ elapsedMs: 31_000, verdict: "FAIL" });
    expect(deadlinesCertifiable([ok!])).toBe(true);
    expect(deadlinesCertifiable([ok!, late!])).toBe(false);
  });

  it("marks a proposed deadline", () => {
    const [row] = scoreCallbackDeadlines([{ request: "nominee_register", requestAt: 0, callbackAt: 1000 }], ROUTES);
    expect(row?.deadline).toEqual({
      source: "sla",
      text: "on_nominee_register: 30 seconds (proposed — no PRD figure; issuer sign-off required)",
      ms: 30_000,
      proposed: true,
    });
  });

  it("falls back to the request's ttl when the route declares no callback deadline", () => {
    // kyc_initiate's SLA is a state window, not a callback deadline.
    const body = { context: { action: "kyc_initiate", ttl: "PT30S" } };
    const [ok, late] = scoreCallbackDeadlines(
      [
        { request: body, requestAt: new Date("2026-10-30T10:00:00Z"), callbackAt: new Date("2026-10-30T10:00:10Z") },
        { request: { action: "kyc_initiate", ttl: "PT30S" }, requestAt: "2026-10-30T10:00:00Z", callbackAt: "2026-10-30T10:00:45Z" },
      ],
      ROUTES,
    );
    expect(ok).toMatchObject({ verdict: "PASS", deadline: { source: "ttl", text: "PT30S", ms: 30_000 } });
    expect(late).toMatchObject({ verdict: "FAIL" });
  });

  it("fails closed without a deadline, and on a missing or impossible callback", () => {
    const [none, calendarTtl, missing, early] = scoreCallbackDeadlines(
      [
        { request: "application_confirm", requestAt: 0, callbackAt: 1 },
        { request: { action: "application_confirm", ttl: "P1M" }, requestAt: 0, callbackAt: 1 },
        { request: "eligibility_check", requestAt: 0, callbackAt: null },
        { request: "eligibility_check", requestAt: 1000, callbackAt: 0 },
      ],
      ROUTES,
    );
    expect(none).toMatchObject({ verdict: "NO_DEADLINE", deadline: null });
    expect(calendarTtl).toMatchObject({ verdict: "NO_DEADLINE" });
    expect(missing).toMatchObject({ verdict: "FAIL", callbackAt: null, elapsedMs: null });
    expect(missing?.detail).toMatch(/no on_eligibility_check arrived/);
    expect(early).toMatchObject({ verdict: "FAIL" });
    expect(deadlinesCertifiable([none!])).toBe(false);
  });

  it("decides a business-day deadline without a calendar only inside N × 24 hours", () => {
    const [quick, slow] = scoreCallbackDeadlines(
      [
        { request: "consent_withdraw", requestAt: "2026-10-30T10:00:00Z", callbackAt: "2026-10-30T12:00:00Z" },
        { request: "consent_withdraw", requestAt: "2026-10-30T10:00:00Z", callbackAt: "2026-10-31T16:00:00Z" },
      ],
      ROUTES,
    );
    expect(quick).toMatchObject({ verdict: "PASS", deadline: { source: "sla", businessDays: 1 } });
    expect(slow).toMatchObject({ verdict: "NEEDS_CALENDAR" });
    expect(deadlinesCertifiable([slow!])).toBe(false);
  });

  it("counts business days on a calendar, in its offset", () => {
    const ist = weekdayCalendar(); // Monday–Friday, +05:30
    // Friday 30 Oct 2026, 18:00 IST: one business day ends with Monday 2 Nov, IST.
    const friday = "2026-10-30T12:30:00Z";
    const rows = scoreCallbackDeadlines(
      [
        { request: "grievance_raise", requestAt: friday, callbackAt: "2026-11-02T18:29:59Z" }, // Mon 23:59:59 IST
        { request: "grievance_raise", requestAt: friday, callbackAt: "2026-11-02T18:30:00Z" }, // Tue 00:00 IST
        // Saturday: the business day is Monday, so one business day ends with Tuesday.
        { request: "grievance_raise", requestAt: "2026-10-31T06:00:00Z", callbackAt: "2026-11-03T12:00:00Z" },
      ],
      ROUTES,
      { calendar: ist },
    );
    expect(rows.map((r) => r.verdict)).toEqual(["PASS", "FAIL", "PASS"]);
    expect(rows[0]?.detail).toBe("due before 2026-11-02T18:30:00.000Z");
    // A holiday on the Monday moves it to Tuesday.
    const [holiday] = scoreCallbackDeadlines([{ request: "grievance_raise", requestAt: friday, callbackAt: "2026-11-03T12:00:00Z" }], ROUTES, {
      calendar: weekdayCalendar({ holidays: ["2026-11-02"] }),
    });
    expect(holiday?.verdict).toBe("PASS");
  });

  it("refuses a pair it cannot score", () => {
    expect(() => scoreCallbackDeadlines([{ request: "quote_request", requestAt: 0, callbackAt: 1 }], ROUTES)).toThrow(/not an asynchronous request with a callback/);
    expect(() => scoreCallbackDeadlines([{ request: "on_application_confirm", requestAt: 0, callbackAt: 1 }], ROUTES)).toThrow(SlaError);
    expect(() => scoreCallbackDeadlines([{ request: "nope", requestAt: 0, callbackAt: 1 }], ROUTES)).toThrow(/not in the route table/);
    expect(() => scoreCallbackDeadlines([{ request: {}, requestAt: 0, callbackAt: 1 }], ROUTES)).toThrow(/names no action/);
    expect(() => scoreCallbackDeadlines([{ request: "eligibility_check", requestAt: "yesterday", callbackAt: 1 }], ROUTES)).toThrow(/is not a time/);
  });
});
