/**
 * Runs certification scenarios against an issuer, with the workbench as the investor app.
 * Each scenario is a list of steps; a scenario stops at its first failed step. Callbacks are
 * awaited in the workbench's evidence log. Scenarios that move the business clock run only when
 * the issuer under test is the workbench's own (`clock` given).
 */
import { randomUUID } from "node:crypto";
import type { Exchange, JsonObject } from "@ondc-fd/fd-transport";
import { request } from "@ondc-fd/fd-transport";
import { loadCatalogue } from "./catalogue.ts";
import type { ScenarioInfo } from "./catalogue.ts";
import { Kit, isObj, obj, parse, expect } from "./kit.ts";
import type { RunTarget, StepResult, ScenarioResult, Step } from "./kit.ts";
import { SCENARIOS } from "./scenarios.ts";

function registeredCodes(k: Kit): StepResult {
  const seen: string[] = [];
  const wrong: string[] = [];
  const check = (err: JsonObject, where: string) => {
    if (!isObj(err) || typeof err["code"] !== "string") return;
    const code = err["code"] as string;
    seen.push(code);
    const c = k.t.codes.get(code);
    if (!c) wrong.push(`${code} (${where}) is not catalogued`);
    else if (c.class !== err["class"]) wrong.push(`${code} (${where}) has class ${String(err["class"])}, catalogued ${c.class}`);
    else if (c.reason && err["reason"] !== undefined && err["reason"] !== c.reason) wrong.push(`${code} (${where}) has reason ${String(err["reason"])}, catalogued ${c.reason}`);
  };
  for (const x of k.t.evidence.since(k.since)) {
    if (x.direction === "out" && x.url.startsWith(k.t.issuer.uri)) check(obj(parse(x.responseBody)["error"]), x.action ?? "?");
    if (x.direction === "in") check(obj(obj(parse(x.requestBody)["message"])["error"]), x.action ?? "?");
  }
  const distinct = [...new Set(seen)];
  return wrong.length === 0 && distinct.length > 0
    ? { name: "every code the issuer returned is catalogued, with its class and reason", ok: true, detail: `${seen.length} rejections, ${distinct.length} codes: ${distinct.sort().join(", ")}` }
    : { name: "every code the issuer returned is catalogued, with its class and reason", ok: false, detail: distinct.length === 0 ? "no rejection was seen to judge" : wrong.slice(0, 5).join("; ") };
}

/** Runs `numbers` (default: every scenario the runner can play) and returns a result per catalogue entry asked for. */
export async function runScenarios(target: RunTarget, numbers?: number[]): Promise<ScenarioResult[]> {
  const catalogue = loadCatalogue();
  const wanted = numbers ? catalogue.filter((s) => numbers.includes(s.number)) : catalogue;
  const kit = new Kit(target, target.evidence.since(0).length > 0 ? target.evidence.since(0).at(-1)!.seq : 0);
  const results: ScenarioResult[] = [];
  const base = (s: ScenarioInfo) => ({ number: s.number, section: s.section, text: s.text, coverage: s.coverage, note: s.note });

  for (const s of wanted) {
    if (s.number === 46) continue; // judged last, over the whole run
    const play = SCENARIOS[s.number];
    if (!play) {
      results.push({ ...base(s), outcome: "skipped", reason: s.coverage === "out-of-scope" ? "needs the ONDC gateway" : s.coverage === "investor-app" ? "needs a person to confirm the investor app's behaviour" : "not modelled yet", steps: [] });
      continue;
    }
    if (s.needsKnownPan && !target.knownPan) {
      results.push({ ...base(s), outcome: "skipped", reason: "needs a PAN the issuer under test holds a relationship for (knownPan)", steps: [] });
      continue;
    }
    if (s.needsClock && !target.clock) {
      results.push({ ...base(s), outcome: "skipped", reason: "moves the business clock: runs only against the workbench's own issuer", steps: [] });
      continue;
    }
    const steps: StepResult[] = [];
    const step: Step = async (name, fn) => {
      try {
        steps.push({ name, ok: true, detail: await fn() });
      } catch (e) {
        steps.push({ name, ok: false, detail: (e as Error).message });
        throw e;
      }
    };
    try {
      await play(kit, step);
      results.push({ ...base(s), outcome: "pass", steps });
    } catch {
      results.push({ ...base(s), outcome: "fail", steps });
    } finally {
      if (s.needsClock) target.clock?.reset();
    }
  }

  const s46 = catalogue.find((s) => s.number === 46)!;
  if (wanted.includes(s46)) {
    const r = registeredCodes(kit);
    results.push({ ...base(s46), outcome: r.ok ? "pass" : "fail", steps: [r] });
  }
  return results.sort((a, b) => a.number - b.number);
}

/** The scenario numbers the runner can play. */
export const playable = (): number[] => [...Object.keys(SCENARIOS).map(Number), 46].sort((a, b) => a - b);

/**
 * The coverage journey (sweep): the workbench, as investor app, sends every request an issuer
 * must answer in `groups`, each in a state where the spec lets it be accepted, so the run
 * exercises the actions no scenario reaches. A step that fails is recorded and the sweep goes on:
 * what it shows is coverage, and the judge decides what each answer means.
 */
export async function runSweep(target: RunTarget, opts: { groups: string[]; etb: boolean; pan?: string }): Promise<StepResult[]> {
  const k = new Kit(target, target.evidence.since(0).at(-1)?.seq ?? 0);
  const steps: StepResult[] = [];
  const has = (g: string) => opts.groups.includes(g);
  const step = async (name: string, fn: () => Promise<string>) => {
    try {
      steps.push({ name, ok: true, detail: await fn() });
    } catch (e) {
      steps.push({ name, ok: false, detail: (e as Error).message });
    }
  };
  const ok = (e: Exchange, what: string, status = 200) => {
    const err = obj(parse(e.responseBody)["error"]);
    expect(!isObj(parse(e.responseBody)["error"]), `${what}: refused with ${String(err["code"])} ${String(err["message"] ?? "")}${err["fieldPath"] ? ` at ${String(err["fieldPath"])}` : ""}`);
    expect(e.status === status, `${what}: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
    return obj(parse(e.responseBody)["message"]);
  };
  const pan = opts.pan ?? "ZZZPZ9999Z";
  const me = target.edge.identity("INVESTOR_APP").subscriberId;

  let quote: JsonObject = {};
  let applicationId = "";
  let version = 1;
  let token = "";
  let depositId = "";
  let deposit: JsonObject = {};
  const consents: Record<string, string> = {};
  if (has("BOOKING")) {
    await step("quote_request, quote_read", async () => {
      ({ quote } = await k.quote());
      ok(await k.send("quote_read", {}, { params: { quoteId: String(quote["quoteId"]) } }), "quote_read");
      return String(quote["quoteId"]);
    });
    await step("consent_grant: ELIGIBILITY_CHECK, KYC, DEPOSIT_BOOKING, SERVICING", async () => {
      for (const purpose of ["ELIGIBILITY_CHECK", "KYC", "DEPOSIT_BOOKING", "SERVICING"]) {
        const g = await k.grant(`APP-SW-${randomUUID().slice(0, 8)}`, purpose);
        ok(g.exchange, `consent_grant ${purpose}`);
        consents[purpose] = g.consentId;
      }
      return Object.values(consents).join(", ");
    });
    await step("application_create, application_read, application_resume", async () => {
      const c = await k.create(quote);
      applicationId = c.applicationId;
      expect(!k.errorOf(c.message), `create: ${JSON.stringify(c.message["error"])}`);
      token = String(obj(c.message["application"])["resumeToken"] ?? "");
      await k.read(applicationId);
      const body = k.t.simulator.compose("application_resume", { applicationId });
      (body["message"] as JsonObject)["resumeToken"] = token;
      ok(await k.send("application_resume", body, { params: { applicationId } }), "application_resume");
      return applicationId;
    });
    const guardedStep = async (action: string, change: (m: JsonObject) => void = () => {}) =>
      step(action, async () => {
        const body = k.onApplication(action, applicationId, quote, version);
        change(body["message"] as JsonObject);
        const { message } = await k.guarded(action, applicationId, body);
        const v = Number(obj(message["application"])["version"]);
        if (!k.errorOf(message) && Number.isFinite(v)) version = v;
        return k.errorOf(message) ? `answered with ${String(k.errorOf(message)!["code"])}` : `v${version}`;
      });
    if (opts.etb) {
      await guardedStep("eligibility_check", (m) => Object.assign(m, { consentId: consents["ELIGIBILITY_CHECK"], identifiers: [{ type: "PAN", value: pan }] }));
    }
    for (const action of ["party_submit", "kyc_initiate", "kyc_assertion_submit", "account_link", "nominee_register"]) await guardedStep(action);
    await step("kyc_status_read", async () => {
      const body = k.t.simulator.compose("kyc_status_read");
      Object.assign(body["message"] as JsonObject, { consentId: consents["KYC"], identifiers: [{ type: "PAN", value: pan }] });
      ok(await k.send("kyc_status_read", body, { params: { issuerSubscriberId: target.issuer.subscriberId } }), "kyc_status_read");
      return "answered";
    });
    await guardedStep("application_confirm");
    await guardedStep("payment_instruct");
    await step("payment_read, then the deposit is booked", async () => {
      ok(await k.send("payment_read", {}, { params: { applicationId } }), "payment_read");
      const booked = await k.awaitOne("on_deposit_booked", k.forApplication(applicationId));
      deposit = obj(booked["deposit"]);
      depositId = String(deposit["depositId"]);
      version = Number(obj(booked["application"])["version"]) || version;
      return depositId;
    });
    await guardedStep("payment_report", (m) => {
      m["paymentInstructionId"] = "PAY-SW-REPORT";
    });
    await step("application_cancel on a second application", async () => {
      const c = await k.create(quote);
      const { message } = await k.guarded("application_cancel", c.applicationId, k.onApplication("application_cancel", c.applicationId, quote, 1));
      return k.errorOf(message) ? `answered with ${String(k.errorOf(message)!["code"])}` : String(obj(message["application"])["state"]);
    });
  }

  if (has("SERVICING") && depositId) {
    for (const action of ["deposit_read", "deposit_accrual_read", "deposit_events_read"]) {
      await step(action, async () => {
        ok(await k.send(action, {}, { params: { depositId } }), action);
        return depositId;
      });
    }
    await step("portfolio_query under a SERVICING consent", async () => {
      const body = k.t.simulator.compose("portfolio_query");
      Object.assign(body["message"] as JsonObject, { consentId: consents["SERVICING"], identifiers: [{ type: "PAN", value: pan }] });
      const m = ok(await k.send("portfolio_query", body), "portfolio_query");
      return `${String(m["totalCount"])} deposits`;
    });
    await step("servicing_request_preview", async () => {
      // Halfway through the deposit's life: a premature withdrawal is before maturity.
      const from = Date.parse(`${String(deposit["valueDate"])}T00:00:00Z`);
      const to = Date.parse(`${String(deposit["maturityDate"])}T00:00:00Z`);
      expect(Number.isFinite(from) && Number.isFinite(to) && to > from, `the booked deposit's valueDate ${String(deposit["valueDate"])} and maturityDate ${String(deposit["maturityDate"])}`);
      const date = new Date(from + Math.floor((to - from) / 86_400_000 / 2) * 86_400_000).toISOString().slice(0, 10);
      ok(await k.preview(depositId, { requestType: "PREMATURE_FULL_WITHDRAWAL", requestedEffectiveDate: date }), "servicing_request_preview");
      return `previewed at ${date}`;
    });
    let servicingRequestId = "";
    await step("servicing_request_create, servicing_request_read", async () => {
      const body = k.t.simulator.compose("servicing_request_create", { depositId });
      const req = obj((body["message"] as JsonObject)["servicingRequest"]);
      servicingRequestId = `SRQ-SW-${randomUUID().slice(0, 8).toUpperCase()}`;
      Object.assign(req, { depositId, servicingRequestId });
      const e = await k.send("servicing_request_create", body, { params: { depositId } });
      expect(e.status === 202, `servicing_request_create: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
      await k.awaitOne("on_servicing_request", k.replyTo(e.messageId!));
      ok(await k.send("servicing_request_read", {}, { params: { servicingRequestId } }), "servicing_request_read");
      return servicingRequestId;
    });
  }

  if (has("DOCUMENTS") && depositId) {
    await step("document_list, document_read", async () => {
      const m = ok(await k.send("document_list", {}, { params: { depositId } }), "document_list");
      const docs = Array.isArray(m["documents"]) ? (m["documents"] as JsonObject[]) : [];
      expect(docs.length > 0, "the deposit has no documents to read");
      ok(await k.send("document_read", {}, { params: { documentId: String(docs[0]!["documentId"]) } }), "document_read");
      return `${docs.length} documents`;
    });
  }

  if (has("BOOKING") && consents["DEPOSIT_BOOKING"]) {
    await step("consent_withdraw", async () => {
      const id = consents["DEPOSIT_BOOKING"]!;
      const e = await k.send("consent_withdraw", k.t.simulator.compose("consent_withdraw", { consentId: id }), { params: { consentId: id } });
      expect(e.status === 202, `consent_withdraw: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
      await k.awaitOne("on_consent_withdraw", k.replyTo(e.messageId!));
      return id;
    });
  }

  if (has("GRIEVANCE") && (depositId || applicationId)) {
    const grievanceId = `GRV-SW-${randomUUID().slice(0, 8).toUpperCase()}`;
    await step("grievance_raise, grievance_read, grievance_update", async () => {
      const body = k.t.simulator.compose("grievance_raise");
      Object.assign(obj((body["message"] as JsonObject)["grievance"]), { grievanceId, raisedAgainst: target.issuer.subscriberId, raisedBy: me, subjectType: depositId ? "DEPOSIT" : "APPLICATION", subjectRef: depositId || applicationId });
      const e = await k.send("grievance_raise", body);
      expect(e.status === 202, `grievance_raise: HTTP ${e.status} ${e.responseBody.slice(0, 200)}`);
      await k.awaitOne("on_grievance_raise", k.replyTo(e.messageId!));
      ok(await k.send("grievance_read", {}, { params: { grievanceId } }), "grievance_read");
      const u = await k.send("grievance_update", k.t.simulator.compose("grievance_update", { grievanceId }), { params: { grievanceId } });
      expect(u.status === 202, `grievance_update: HTTP ${u.status} ${u.responseBody.slice(0, 200)}`);
      await k.awaitOne("on_grievance_update", k.replyTo(u.messageId!));
      return grievanceId;
    });
    await step("sla_escalation", async () => {
      const body = k.t.simulator.compose("sla_escalation");
      Object.assign(body["message"] as JsonObject, { subjectType: "GRIEVANCE", subjectRef: grievanceId });
      ok(await k.send("sla_escalation", body), "sla_escalation");
      return "receipted";
    });
  }
  return steps;
}
