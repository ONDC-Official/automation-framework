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
import type { JsonObject } from "@ondc-fd/fd-edge";
import type { Route } from "@ondc-fd/fd-routes";
import type { FdValidator } from "@ondc-fd/fd-schemas";
import type { SessionCache, WorkbenchEngine } from "../engine.ts";
import { isObj, obj } from "../json.ts";
import type { JvalTest } from "../jval.ts";
import { runTests } from "../jval.ts";
import type { ApiData } from "../mapper.ts";
import { describeRule, schemaLines } from "../validate.ts";
import type { Report } from "./html.ts";
import { generateCustomHTMLReport } from "./html.ts";
import type { JMessage } from "./journey/index.ts";
import { judgeJourney } from "./journey/index.ts";

export interface ReportDeps {
  engine: WorkbenchEngine;
  routes: Route[];
  validator: FdValidator;
  /** The L1 rules of an action (FD's build `x-validations._TESTS_[action]`). */
  rules: (action: string) => Promise<JvalTest[]>;
  /** automation-db: the flows' payloads, and where the report is saved. */
  db?: { url: string; apiKey?: string };
}

type FlowSummary = Record<string, { total: number; completed: number }>;
/** A payload as automation-db keeps it (the engine's `store`). */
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
  const session = await d.engine.sessionRecord(sessionId);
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
  const rec = await d.engine.flowRecord(s, flowId);
  if (!rec) return { valid_flow: false, errors: [esc(`${flowId} has no transaction in this session: it was not run`)], messages: {} };
  const payloads = await fetchPayloads(d, rec.t.apiList.map((a) => a.payloadId));

  const errors: string[] = [];
  for (const step of rec.map.sequence) if (step.status !== "COMPLETE") errors.push(`${step.actionId} (${step.actionType}) was not completed: the flow stopped with it ${step.status}`);
  for (const step of rec.map.missedSteps) errors.push(`${step.actionId} (${step.actionType}) was missed`);

  const messages: Record<string, string> = {};
  const counters: Record<string, number> = {};
  const journey: JMessage[] = [];
  const lastRequest = new Map<string, JMessage>();
  for (const entry of rec.t.apiList) {
    const n = (counters[entry.action] = (counters[entry.action] ?? 0) + 1);
    const key = `${entry.action}_${n}`;
    const route = d.routes.find((r) => r.action === entry.action);
    const p = payloads.get(entry.payloadId);
    messages[key] = JSON.stringify(await judgeMessage(d, route, entry, p));
    if (route && p) journey.push(...journeyMessages(key, route, entry, p, lastRequest));
  }
  // The journey judges the issuer under test; the workbench's own issuer is not judged.
  if (s.npType === "BPP") errors.push(...judgeJourney(journey));
  return { valid_flow: errors.length === 0, errors: errors.map(esc), messages };
}

/** One message's checks: `{ response, passed, failed }`, the report service's TestResult. */
async function judgeMessage(d: ReportDeps, route: Route | undefined, entry: ApiData, p: StoredPayload | undefined) {
  const passed: string[] = [];
  const failed: string[] = [];
  const answer = p?.jsonResponse?.response ?? entry.response;
  if (!route) failed.push(`${entry.action} is not an FD action`);
  else if (!p) failed.push("The payload could not be read from automation-db");
  else {
    const body = isObj(p.jsonRequest) && isObj(p.jsonRequest["context"]) ? (p.jsonRequest as JsonObject) : undefined;
    if (route.requestSchema && body) {
      const v = d.validator.request(route.action, body);
      if (v.valid) passed.push(`Request: valid against the ${route.action} schema (L0)`);
      else failed.push(...schemaLines(v.errors).map((l) => `Request schema: ${l}`));
      const rules = await d.rules(route.action);
      const broken = runTests(rules, body);
      for (const f of broken) failed.push(`Request rule ${f.name}: ${f.pointer} ${describeRule(f.rule)} (L1)`);
      if (rules.length && !broken.length) passed.push(`Request: passes the ${rules.length} ${route.action} rule${rules.length > 1 ? "s" : ""} of FD's build (L1)`);
    }
    if (route.responseSchema && p.httpStatus === 200 && isObj(answer) && answer["error"] === undefined) {
      const v = d.validator.response(route.action, answer);
      if (v.valid) passed.push(`Answer: valid against the ${route.action} answer schema (L0)`);
      else failed.push(...schemaLines(v.errors).map((l) => `Answer schema: ${l}`));
    }
  }
  if (entry.judged) {
    if (entry.judged.findings.length) failed.push(...entry.judged.findings.map((f) => `The flow's check (L2): ${f}`));
    else passed.push("The flow's check (L2): as the flow expects");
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
