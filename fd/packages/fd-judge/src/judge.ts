/**
 * fd-judge: a verdict on one participant from the evidence of what it exchanged with the
 * workbench. The same function gives the live verdict (on the evidence so far) and the final
 * one (on all of it). Every check names the exchanges it rests on.
 *
 *   conformance      the edge's error findings on the participant's messages and answers; a
 *                    refusal in a business class (PRODUCT, SERVICING, …) is an outcome, not a fault
 *   outcomes         those business refusals, listed (never failing)
 *   faults           a deliberately faulty message from the workbench must be refused
 *   callbacks        every ASYNC request the participant accepted is answered by its callback
 *   receipts         every callback and webhook the workbench delivered is acknowledged
 *   sla              the spec's response times that a run can measure
 *   scenarios        certification scenarios run against the participant, when there are any
 *   investor-app-pack  the investor-app conformance pack, when it was run against the participant
 *   coverage         which of the role's actions were exercised
 *   workbench        the workbench's own defects, which make the run unreliable
 *
 * The verdict:
 *   FAIL          any check fails
 *   INCOMPLETE    nothing fails, but some action the participant must take part in was not
 *                 exercised — so nothing can be said about it yet
 *   PASS          nothing fails and every such action was exercised
 *   NO EVIDENCE   nothing fails and the participant exchanged nothing with the workbench
 * The actions it must take part in are its role's, in the action groups it declares
 * (`actionGroups`; all of them when it declares none).
 */
import type { Exchange } from "@ondc-fd/fd-transport";
import type { Route } from "@ondc-fd/fd-routes";

export type Outcome = "pass" | "fail" | "info" | "not-run";

export interface CheckItem {
  seq?: number;
  action?: string | null;
  message: string;
}

export interface Check {
  id: "conformance" | "outcomes" | "faults" | "callbacks" | "receipts" | "sla" | "scenarios" | "investor-app-pack" | "coverage" | "workbench";
  title: string;
  outcome: Outcome;
  summary: string;
  items: CheckItem[];
}

export interface ScenarioOutcome {
  number: number;
  text: string;
  coverage: string;
  outcome: "pass" | "fail" | "skipped";
  steps?: { name: string; ok: boolean; detail: string }[];
}

export interface PackCheck {
  id: string;
  name: string;
  outcome: "pass" | "fail";
  steps?: { name: string; ok: boolean; detail: string }[];
}

export interface Verdict {
  participant: string;
  role: "DEPOSIT_ISSUER" | "INVESTOR_APP";
  verdict: "PASS" | "INCOMPLETE" | "FAIL" | "NO EVIDENCE";
  judgedAt: string;
  window: { fromSeq: number; toSeq: number; from?: string; to?: string };
  counts: { exchanges: number; fromParticipant: number; toParticipant: number };
  checks: Check[];
  coverage: { required: string[]; exercised: string[]; actionGroups: string[] };
}

export interface JudgeInput {
  exchanges: Exchange[];
  participant: string;
  role: "DEPOSIT_ISSUER" | "INVESTOR_APP";
  routes: Route[];
  scenarios?: ScenarioOutcome[];
  /** The investor-app conformance pack's checks, when it was run against the participant. */
  investorAppChecks?: PackCheck[];
  /**
   * The action groups the participant declares (DISCOVERY, BOOKING, SERVICING, DOCUMENTS,
   * GRIEVANCE). Only their actions are required for PASS. Absent or empty: every group.
   */
  actionGroups?: string[];
  /** How long a callback may still be on its way before it counts as missing, ms. */
  callbackGraceMs?: number;
  now?: number;
}

const parse = (text: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(text) as unknown;
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const isNack = (text: string) => obj(obj(parse(text)["message"])["ack"])["status"] === "NACK";
const isAck = (text: string) => obj(obj(parse(text)["message"])["ack"])["status"] === "ACK";
/** A code's class, from its name (FD-<CLASS>-NNNN). PROTOCOL, PARTICIPANT and TECHNICAL refusals mean the message was wrong; the others are business decisions. */
const isBusinessCode = (code: string) => {
  const cls = /^FD-([A-Z]+)-\d{4}$/.exec(code)?.[1];
  return cls !== undefined && !["PROTOCOL", "PARTICIPANT", "TECHNICAL"].includes(cls);
};

/** The response-time limits a run can measure, read from a route's free-text x-fd-sla. */
export function measurableSla(sla: string | null | undefined, action: string): { answerMs?: number; p95Ms?: number; callbackMs?: number } | undefined {
  if (!sla) return undefined;
  const p95 = /P95\s*≤\s*(\d+(?:\.\d+)?)\s*s\b/.exec(sla);
  if (p95) return { p95Ms: Number(p95[1]) * 1000 };
  const response = /Response:\s*(\d+(?:\.\d+)?)\s*seconds?/i.exec(sla);
  if (response) return { answerMs: Number(response[1]) * 1000 };
  const callback = new RegExp(`^(?:on_${action}:\\s*)?(\\d+(?:\\.\\d+)?)\\s*seconds?\\b`, "i").exec(sla.trim());
  if (callback) return { callbackMs: Number(callback[1]) * 1000 };
  return undefined;
}

const p95 = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]!;
};

export function judge(input: JudgeInput): Verdict {
  const { participant, role, routes } = input;
  const now = input.now ?? Date.now();
  const grace = input.callbackGraceMs ?? 30_000;
  const byAction = new Map(routes.map((r) => [r.action, r]));
  const mine = input.exchanges.filter((e) => e.counterparty === participant);
  const out = mine.filter((e) => e.direction === "out");
  const inn = mine.filter((e) => e.direction === "in");
  const checks: Check[] = [];
  const at = (e: Exchange) => Date.parse(e.at);

  // ── workbench defects ──
  const defects = mine.flatMap((e) => e.findings.filter((f) => f.code === "WORKBENCH_DEFECT").map((f) => ({ seq: e.seq, action: e.action, message: f.message })));
  checks.push({ id: "workbench", title: "The workbench behaved", outcome: defects.length ? "fail" : "pass", summary: defects.length ? `${defects.length} workbench defects: this run cannot be relied on` : "no workbench defects", items: defects });

  // ── conformance ──
  const conformance: CheckItem[] = [];
  const outcomes: CheckItem[] = [];
  for (const e of inn) {
    // An inbound message the workbench refused, or flagged, is the participant's error, unless the refusal was a business decision.
    for (const f of e.findings) {
      if (f.severity !== "error" || f.code === "WORKBENCH_DEFECT") continue;
      (isBusinessCode(f.code) ? outcomes : conformance).push({ seq: e.seq, action: e.action, message: `${f.code}: ${f.message}${f.fieldPath ? ` (${f.fieldPath})` : ""}` });
    }
    if (e.findings.length === 0 && isNack(e.responseBody)) {
      const err = obj(parse(e.responseBody)["error"]);
      conformance.push({ seq: e.seq, action: e.action, message: `refused: ${String(err["code"])} ${String(err["message"] ?? "")}` });
    }
  }
  for (const e of out.filter((x) => !x.fault)) {
    for (const f of e.findings) if (f.severity === "error" && f.code !== "WORKBENCH_DEFECT") conformance.push({ seq: e.seq, action: e.action, message: `answer: ${f.code}: ${f.message}${f.fieldPath ? ` (${f.fieldPath})` : ""}` });
  }
  checks.push({ id: "conformance", title: "Messages and answers follow the spec", outcome: conformance.length ? "fail" : mine.length ? "pass" : "not-run", summary: conformance.length ? `${conformance.length} ${conformance.length === 1 ? "problem" : "problems"}` : `${mine.length} exchanges, no problems`, items: conformance });
  checks.push({ id: "outcomes", title: "Requests declined for business reasons", outcome: "info", summary: outcomes.length ? `${outcomes.length} declined: valid requests, not conformance problems` : "none", items: outcomes });

  // ── deliberate faults ──
  const faulted = out.filter((e) => e.fault);
  const accepted = faulted.filter((e) => e.status !== null && !isNack(e.responseBody));
  checks.push({
    id: "faults",
    title: "Deliberately faulty messages are refused",
    outcome: faulted.length === 0 ? "not-run" : accepted.length ? "fail" : "pass",
    summary: faulted.length === 0 ? "no faults were sent" : accepted.length ? `${accepted.length} of ${faulted.length} faulty messages were accepted` : `all ${faulted.length} refused`,
    items: faulted.map((e) => ({ seq: e.seq, action: e.action, message: `${e.fault}: ${isNack(e.responseBody) ? `refused with ${String(obj(parse(e.responseBody)["error"])["code"])}` : `ACCEPTED (HTTP ${e.status})`}` })),
  });

  // ── callbacks the participant owes ──
  const owed: CheckItem[] = [];
  let answered = 0;
  let waiting = 0;
  for (const e of out) {
    const r = e.action ? byAction.get(e.action) : undefined;
    if (!r || r.kind !== "operation" || r.mode !== "ASYNC_ACK_CALLBACK" || e.status !== 202 || e.fault) continue;
    const cb = inn.find((x) => x.action === r.callback && obj(parse(x.requestBody)["fdEnvelope"])["inReplyTo"] === e.messageId);
    if (cb) answered++;
    else if (now - at(e) < grace) waiting++;
    else owed.push({ seq: e.seq, action: e.action, message: `no ${r.callback} for message ${e.messageId}` });
  }
  checks.push({ id: "callbacks", title: "Every accepted request gets its callback", outcome: owed.length ? "fail" : answered + waiting === 0 ? "not-run" : "pass", summary: `${answered} answered${waiting ? `, ${waiting} still within ${grace / 1000}s` : ""}${owed.length ? `, ${owed.length} missing` : ""}`, items: owed });

  // ── receipts for what the workbench delivered ──
  const unreceipted: CheckItem[] = [];
  let receipted = 0;
  for (const e of out) {
    const r = e.action ? byAction.get(e.action) : undefined;
    // A deliberately faulty one is the faults check's: refusing it is right.
    if (!r || (r.kind !== "callback" && r.kind !== "webhook") || e.fault) continue;
    if (e.status === 200 && isAck(e.responseBody)) receipted++;
    else unreceipted.push({ seq: e.seq, action: e.action, message: e.status === null ? `not delivered: ${e.error ?? "no answer"}` : `HTTP ${e.status}${isNack(e.responseBody) ? `, NACK ${String(obj(parse(e.responseBody)["error"])["code"])}` : ", no ACK"}` });
  }
  checks.push({ id: "receipts", title: "Callbacks and webhooks are acknowledged", outcome: unreceipted.length ? "fail" : receipted ? "pass" : "not-run", summary: unreceipted.length ? `${unreceipted.length} of ${receipted + unreceipted.length} not acknowledged` : `${receipted} acknowledged`, items: unreceipted });

  // ── SLA ──
  const sla: CheckItem[] = [];
  let measured = 0;
  const slow: CheckItem[] = [];
  const answerTimes = new Map<string, number[]>();
  for (const e of out) {
    const r = e.action ? byAction.get(e.action) : undefined;
    if (!r || r.mode !== "SYNC" || e.status === null || e.fault) continue;
    const limit = measurableSla(r.sla, r.action);
    if (!limit) continue;
    if (limit.answerMs !== undefined) {
      measured++;
      if (e.durationMs > limit.answerMs) slow.push({ seq: e.seq, action: e.action, message: `answered in ${e.durationMs} ms; the spec allows ${limit.answerMs} ms` });
    }
    if (limit.p95Ms !== undefined) answerTimes.set(r.action, [...(answerTimes.get(r.action) ?? []), e.durationMs]);
  }
  for (const [action, xs] of answerTimes) {
    const limit = measurableSla(byAction.get(action)!.sla, action)!.p95Ms!;
    measured += xs.length;
    const v = p95(xs);
    if (v > limit) slow.push({ action, message: `P95 ${v} ms over ${xs.length} answers; the spec allows ${limit} ms` });
    else sla.push({ action, message: `P95 ${v} ms over ${xs.length} answers (limit ${limit} ms)` });
  }
  for (const e of out) {
    const r = e.action ? byAction.get(e.action) : undefined;
    if (!r || r.mode !== "ASYNC_ACK_CALLBACK" || e.status !== 202 || !r.callback) continue;
    const limit = measurableSla(r.sla, r.action)?.callbackMs ?? measurableSla(byAction.get(r.callback)?.sla, r.callback)?.callbackMs;
    if (limit === undefined) continue;
    const cb = inn.find((x) => x.action === r.callback && obj(parse(x.requestBody)["fdEnvelope"])["inReplyTo"] === e.messageId);
    if (!cb) continue;
    measured++;
    const took = at(cb) - at(e);
    if (took > limit) slow.push({ seq: cb.seq, action: cb.action, message: `${r.callback} arrived after ${took} ms; the spec allows ${limit} ms` });
  }
  checks.push({ id: "sla", title: "Response times the spec sets", outcome: slow.length ? "fail" : measured ? "pass" : "not-run", summary: slow.length ? `${slow.length} over the limit` : measured ? `${measured} measured, all within` : "nothing measurable was exchanged", items: [...slow, ...sla] });

  // ── scenarios ──
  if (input.scenarios && input.scenarios.length > 0) {
    const ran = input.scenarios.filter((s) => s.outcome !== "skipped");
    const failed = ran.filter((s) => s.outcome === "fail");
    checks.push({
      id: "scenarios",
      title: "Certification scenarios",
      outcome: ran.length === 0 ? "not-run" : failed.length ? "fail" : "pass",
      summary: `${ran.length - failed.length} of ${ran.length} passed; ${input.scenarios.length - ran.length} not playable yet`,
      items: failed.map((s) => ({ message: `#${s.number} ${s.text.replace(/\*\*/g, "")}: ${s.steps?.find((x) => !x.ok)?.detail ?? "failed"}` })),
    });
  }

  // ── the investor-app conformance pack ──
  if (input.investorAppChecks && input.investorAppChecks.length > 0) {
    const failed = input.investorAppChecks.filter((c) => c.outcome === "fail");
    checks.push({
      id: "investor-app-pack",
      title: "Investor-app conformance pack",
      outcome: failed.length ? "fail" : "pass",
      summary: `${input.investorAppChecks.length - failed.length} of ${input.investorAppChecks.length} passed`,
      items: failed.map((c) => ({ message: `${c.id} ${c.name}: ${c.steps?.find((x) => !x.ok)?.detail ?? "failed"}` })),
    });
  }

  // ── coverage ──
  // Every action the role takes part in: requests it sends or answers, callbacks and webhooks it sends or receives.
  const groups = input.actionGroups && input.actionGroups.length > 0 ? input.actionGroups : [...new Set(routes.map((r) => r.actionGroup))].sort();
  const required = routes.filter((r) => (r.sender === role || r.receiver === role) && groups.includes(r.actionGroup)).map((r) => r.action).sort();
  const exercised = [...new Set(mine.filter((e) => e.action && (e.direction === "out" ? e.status !== null && !e.fault && !isNack(e.responseBody) : e.findings.every((f) => f.severity !== "error"))).map((e) => e.action!))].filter((a) => required.includes(a)).sort();
  const missing = required.filter((a) => !exercised.includes(a));
  checks.push({
    id: "coverage",
    title: `Actions ${role === "DEPOSIT_ISSUER" ? "a deposit issuer" : "an investor app"} takes part in (${groups.join(", ")})`,
    outcome: missing.length ? "not-run" : "pass",
    summary: `${exercised.length} of ${required.length} exercised${missing.length ? `; ${missing.length} not yet` : ""}`,
    items: missing.map((a) => ({ action: a, message: "not exercised in this run" })),
  });

  const failing = checks.some((c) => c.outcome === "fail");
  return {
    participant,
    role,
    // A failed check is evidence of its own (a scenario or pack run), so FAIL comes first.
    verdict: failing ? "FAIL" : mine.length === 0 ? "NO EVIDENCE" : missing.length > 0 ? "INCOMPLETE" : "PASS",
    judgedAt: new Date(now).toISOString(),
    window: { fromSeq: mine[0]?.seq ?? 0, toSeq: mine.at(-1)?.seq ?? 0, ...(mine[0] ? { from: mine[0].at, to: mine.at(-1)!.at } : {}) },
    counts: { exchanges: mine.length, fromParticipant: inn.length, toParticipant: out.length },
    checks,
    coverage: { required, exercised, actionGroups: groups },
  };
}
