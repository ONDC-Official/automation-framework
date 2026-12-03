/**
 * The report for an FD session: what the report service does for a Beckn domain (automation-report-
 * service `ReportService.generate`), done by the FD workbench for FD. The website's Generate Report
 * sends the same request (`POST …/report?sessionId=&user_id=`, body `{ <flowId>: [payloadIds],
 * flow_summary }`), and gets the same answer (`{ html, flowResults }`); the report is saved to
 * automation-db as the report service saves it (`report/PW_<sessionId>`, and the per-flow results),
 * so View Report reads it back like any domain's.
 *
 * Per flow (its transaction in the session's flowMap), from the payloads automation-db holds for it:
 *   each message   `<action>_<n>`: L0, the action's request schema (and a SYNC answer's schema);
 *                  L1, the action's rules in FD's build (x-validations); L2, the flow's own check of
 *                  the step, as it was made live (judge.ts)
 *   the flow       its steps all complete (the flow sequence), and, for an issuer under test, the
 *                  journey checks across its messages (journey/)
 * A REPORTABLE flow of the session that was not tested is listed in the summary.
 */
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { Route } from "@ondc-fd/fd-routes";
import type { FdValidator } from "@ondc-fd/fd-schemas";
import type { SessionCache } from "../../fd-mock-service/index.ts";
import type { FlowProcessor } from "../../fd-mock-service/index.ts";
import { isObj, obj } from "../../utils/json.ts";
import type { JvalTest } from "../../validations/index.ts";
import { runTests } from "../../validations/index.ts";
import type { ApiData } from "../../fd-mock-service/index.ts";
import { describeRule, schemaLines } from "../../fd-api-service/index.ts";
import type { Report } from "../templates/generate-report.ts";
import { generateCustomHTMLReport } from "../templates/generate-report.ts";
import type { JMessage } from "./journey/journey-checks.ts";
import { judgeJourney } from "./journey/journey-checks.ts";
import { continuity } from "./continuity.ts";
import { CHECKS } from "../../validations/index.ts";

export interface ReportDeps {
  flows: FlowProcessor;
  routes: Route[];
  validator: FdValidator;
  /** The L1 rules of an action (FD's build `x-validations._TESTS_[action]`). */
  rules: (action: string) => Promise<JvalTest[]>;
  /** automation-db: the flows' payloads, and where the report is saved. */
  db?: { url: string; apiKey?: string };
}

type FlowSummary = Record<string, { total: number; completed: number }>;
/** A payload as automation-db keeps it (the recorder's `store`). */
interface StoredPayload {
  payloadId: string;
  action: string;
  jsonRequest?: unknown;
  jsonResponse?: { response?: unknown };
  httpStatus?: number;
}

/** HTML-escapes text the report shows (the template interpolates it as it is). */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export class ReportError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The report for session `sessionId` on the flows `request` names; saved to automation-db. */
export async function generateReport(d: ReportDeps, sessionId: string, request: JsonObject, userId?: string): Promise<{ html: string; flowResults: Record<string, "PASS" | "FAIL"> }> {
  const session = await d.flows.sessionRecord(sessionId);
  if (!session) throw new ReportError(404, `Session details not found for session: ${sessionId}`);
  const summary = isObj(request["flow_summary"]) ? (request["flow_summary"] as unknown as FlowSummary) : undefined;
  const flowIds = Object.keys(request).filter((k) => k !== "flow_summary");

  const report: Report = { finalReport: {}, flowErrors: {} };
  // The report service's summary line for flows that should have been tested: the session's REPORTABLE flows.
  const untested = Object.values(session.flowConfigs ?? {}).filter((f) => f.tags?.includes("REPORTABLE") && !flowIds.includes(f.id)).map((f) => f.id);
  if (untested.length) report.finalReport["mandatoryFlows"] = esc(`${untested.join(", ")} is/are mandatory and should be tested.`);

  for (const flowId of flowIds) report.flowErrors[flowId] = await reportFlow(d, session, flowId);

  const out = generateCustomHTMLReport(report, sessionId, (session.flowMap ?? {}) as Record<string, string>);
  await save(d, sessionId, out.html, out.flowResults, summary, userId);
  return out;
}

async function reportFlow(d: ReportDeps, s: SessionCache, flowId: string): Promise<Report["flowErrors"][string]> {
  const rec = await d.flows.flowRecord(s, flowId);
  if (!rec) {
    // As the report service words a flow with no payloads: its first step was never found.
    const first = s.flowConfigs?.[flowId]?.sequence[0]?.type ?? "the first step";
    return { valid_flow: false, errors: [esc(`Error: Expected '${first}' after 'start', but found 'undefined'.`)], messages: {} };
  }
  const payloads = await fetchPayloads(d, rec.t.apiList.map((a) => a.payloadId));

  // Flow sequence errors, in the report service's words. Every step of an FD flow is mandatory.
  const errors: string[] = [];
  const steps = rec.map.sequence;
  for (const m of rec.map.missedSteps) {
    const at = steps.findIndex((x) => x.actionId === m.actionId);
    const prev = at > 0 ? steps[at - 1]!.actionType : "start";
    const found = steps.slice(at + 1).find((x) => x.status === "COMPLETE")?.actionType ?? "undefined";
    errors.push(`Error: Expected '${m.actionType}' after '${prev}', but found '${found}'.`);
  }
  const missing = steps.filter((x) => x.status !== "COMPLETE").map((x) => x.actionId);
  if (missing.length) errors.push(`Error: flow '${flowId}' is missing ${missing.length} mandatory step(s): ${missing.join(", ")}. These must all be exercised for this flow to be valid.`);
  const unreadable = [...new Set(rec.t.apiList.filter((a) => !payloads.has(a.payloadId)).map((a) => a.action))];
  if (unreadable.length && d.db) errors.push(`Error: flow '${flowId}' ran ${unreadable.length} mandatory step(s) whose payloads are missing from the workbench payload DB: ${unreadable.join(", ")}. They cannot be validated until the payloads are available.`);

  // Per message: L0+L1, the sync answer, continuity, the step's L2 (live), and the journey (issuer under test).
  const counters: Record<string, number> = {};
  const journey: JMessage[] = [];
  const lastRequest = new Map<string, JMessage>();
  const keyed: { key: string; entry: ApiData; route: Route | undefined; p: StoredPayload | undefined }[] = [];
  for (const entry of rec.t.apiList) {
    const n = (counters[entry.action] = (counters[entry.action] ?? 0) + 1);
    const key = `${entry.action}_${n}`;
    const route = d.routes.find((r) => r.action === entry.action);
    const p = payloads.get(entry.payloadId);
    keyed.push({ key, entry, route, p });
    if (route && p) journey.push(...journeyMessages(key, route, entry, p, lastRequest));
  }
  const journeyLines = s.npType === "BPP" ? judgeJourney(journey, flowId) : new Map();
  const messages: Record<string, string> = {};
  const prior: JsonObject[] = [];
  for (const { key, entry, route, p } of keyed) {
    const r = await judgeMessage(d, route, entry, p, flowId, prior);
    const j = journeyLines.get(key);
    if (j) {
      r.passed.push(...j.passed.map(esc));
      r.failed.push(...j.failed.map(esc));
    }
    messages[key] = JSON.stringify(r);
    const ctx = p && isObj(p.jsonRequest) ? obj(p.jsonRequest["context"]) : {};
    if (Object.keys(ctx).length) prior.push(ctx);
  }
  return { valid_flow: errors.length === 0, errors: errors.map(esc), messages };
}

const L01 = "L0+L1 (schema + JVAL business rules)";
const ruleOf = (name: string) => CHECKS.find((c) => c.name === name);

/** One message's checks: `{ response, passed, failed }`, the report service's TestResult, in its wording. */
async function judgeMessage(d: ReportDeps, route: Route | undefined, entry: ApiData, p: StoredPayload | undefined, flowId: string, prior: JsonObject[]) {
  const passed: string[] = [];
  const failed: string[] = [];
  const answer = p?.jsonResponse?.response ?? entry.response;
  if (!route) failed.push(`'${entry.action}' was not checked: it is not an FD action`);
  else if (!p) failed.push(`'${entry.action}' was not checked: its payload is missing from the workbench payload DB`);
  else {
    const body = isObj(p.jsonRequest) && isObj(p.jsonRequest["context"]) ? (p.jsonRequest as JsonObject) : undefined;
    if (route.requestSchema && body) {
      const problems: string[] = [];
      const v = d.validator.request(route.action, body);
      if (!v.valid) problems.push(...schemaLines(v.errors));
      const seen = new Set(problems.map((l) => l.slice(0, l.indexOf(":"))));
      for (const f of runTests(await d.rules(route.action), body)) if (!seen.has(f.pointer)) problems.push(`${f.pointer}: ${f.name}: ${describeRule(f.rule)}`);
      if (problems.length) failed.push(...problems.map((x) => `${L01}: ${x}`));
      else passed.push(`${L01}: ${route.action} passed schema + L1 validation`);
      // The report service's continuity checks; FD: the timestamp for requests only, not a deliberate replay.
      const c = continuity(obj(body["context"]), prior, { timestamp: route.kind === "operation" && !entry.messageId.endsWith("#replay") });
      passed.push(...c.passed);
      failed.push(...c.failed);
    }
    if (route.responseSchema && p.httpStatus === 200 && isObj(answer) && answer["error"] === undefined) {
      const v = d.validator.response(route.action, answer);
      if (!v.valid) failed.push(`Issue with sync response: ${schemaLines(v.errors).join(", ")}`);
    }
  }
  // The step's L2, as judged live (judge.ts), labelled by its check's rule id.
  const j = entry.judged;
  if (j) {
    j.findings.forEach((f, i) => {
      const rule = ruleOf(j.rules?.[i] ?? "");
      failed.push(`[${flowId}] ${rule?.id ?? "FD-L2"}: ${f}`);
    });
    for (const name of j.passed ?? []) {
      const rule = ruleOf(name);
      if (rule) passed.push(`[${flowId}] ${rule.id}: ${rule.title}`);
    }
  }
  return { response: display(answer, p?.httpStatus), passed: passed.map(esc), failed: failed.map(esc) };
}

/** What the report shows for the answer: an ACK, or a NACK with its error (FD's SYNC answers carry no ack of their own). */
function display(answer: unknown, httpStatus: number | undefined): JsonObject {
  const a = obj(answer);
  const error = obj(a["error"] ?? obj(a["message"])["error"]);
  const stated = obj(obj(a["message"])["ack"])["status"];
  const ok = typeof stated === "string" ? stated === "ACK" : Object.keys(error).length === 0 && (httpStatus === undefined || (httpStatus >= 200 && httpStatus < 300));
  const status = typeof stated === "string" ? stated : ok ? "ACK" : "NACK";
  return { message: { ack: { status } }, ...(Object.keys(error).length ? { error: { code: esc(String(error["code"] ?? "")), message: esc(String(error["message"] ?? "")) } } : {}) };
}

/** The journey's messages in one payload: the request, and the issuer's SYNC answer to it. */
function journeyMessages(key: string, route: Route, entry: ApiData, p: StoredPayload, lastRequest: Map<string, JMessage>): JMessage[] {
  const body = isObj(p.jsonRequest) && !("method" in p.jsonRequest && "url" in p.jsonRequest) ? (p.jsonRequest as JsonObject) : {};
  const ctx = obj(body["context"]);
  const sent = typeof ctx["timestamp"] === "string" ? (ctx["timestamp"] as string) : entry.timestamp;
  const answered = route.answers ? lastRequest.get(route.answers) : undefined;
  const request: JMessage = { key, action: route.action, from: route.sender, kind: "request", body, at: sent, refused: isObj(obj(body["message"])["error"]), ...(answered ? { request: answered } : {}) };
  const out = [request];
  if (route.sender === "INVESTOR_APP") lastRequest.set(route.action, request);
  const answer = p.jsonResponse?.response;
  if (route.mode === "SYNC" && isObj(answer)) out.push({ key, action: route.action, from: route.receiver, kind: "answer", body: answer as JsonObject, at: entry.timestamp, request, refused: answer["error"] !== undefined });
  return out;
}

async function fetchPayloads(d: ReportDeps, ids: string[]): Promise<Map<string, StoredPayload>> {
  const out = new Map<string, StoredPayload>();
  if (!d.db || ids.length === 0) return out;
  const r = await fetch(`${d.db.url.replace(/\/+$/, "")}/payload/ids`, { method: "POST", headers: { "content-type": "application/json", ...(d.db.apiKey ? { "x-api-key": d.db.apiKey } : {}) }, body: JSON.stringify({ payload_ids: ids }) });
  // automation-db answers 404 when none of the ids resolve.
  if (r.status === 404) return out;
  if (!r.ok) throw new ReportError(502, `automation-db did not return the payloads (HTTP ${r.status})`);
  for (const p of ((await r.json()) as { payloads?: StoredPayload[] }).payloads ?? []) out.set(p.payloadId, p);
  return out;
}

/** Saves the report as the report service does: the HTML at `report/PW_<sessionId>`, the per-flow results as the session's analytics. */
async function save(d: ReportDeps, sessionId: string, html: string, flowResults: Record<string, "PASS" | "FAIL">, summary: FlowSummary | undefined, userId?: string): Promise<void> {
  if (!d.db) return;
  const base = d.db.url.replace(/\/+$/, "");
  const headers = { "content-type": "application/json", ...(d.db.apiKey ? { "x-api-key": d.db.apiKey } : {}) };
  const totals = summary ? { total_tests: Object.values(summary).reduce((n, f) => n + f.total, 0), passed_tests: Object.values(summary).reduce((n, f) => n + f.completed, 0) } : {};
  const query = userId ? `?userId=${encodeURIComponent(userId)}` : "";
  try {
    const r = await fetch(`${base}/report/PW_${encodeURIComponent(sessionId)}${query}`, { method: "POST", headers, body: JSON.stringify({ data: `data:text/html;base64,${Buffer.from(html).toString("base64")}`, ...(summary ? { flow_summary: summary } : {}), ...totals }) });
    if (!r.ok) console.error(`[workbench] report PW_${sessionId}: automation-db did not save it (HTTP ${r.status})`);
    if (Object.keys(flowResults).length) {
      const a = await fetch(`${base}/api/sessions/${encodeURIComponent(sessionId)}/analytics`, { method: "POST", headers, body: JSON.stringify({ flowSummary: summary, flowMap: flowResults }) });
      if (!a.ok) console.error(`[workbench] analytics ${sessionId}: automation-db did not save them (HTTP ${a.status})`);
    }
  } catch (e) {
    console.error(`[workbench] report PW_${sessionId}: ${(e as Error).message}`);
  }
}
