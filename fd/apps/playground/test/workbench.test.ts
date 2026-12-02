/**
 * FD on the Beckn workbench.
 *
 *   - the flow state, by the mock service's rules (mapper and pending-step truth table);
 *   - every step of the FD build's 13 flows (fixtures/fd-flows.json, as the config service
 *     serves them) is one the workbench can send or answer;
 *   - end to end: each flow in each role it tests, the website's part played over a Redis like
 *     the website's (a session record, flows/new, current-status) and the participant played by
 *     the test participant, until every step of the flow is COMPLETE with no missed step.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { request } from "@ondc-fd/fd-edge";
import type { JsonObject } from "@ondc-fd/fd-edge";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import type { Playground } from "../src/playground.ts";
import { startPlayground } from "../src/playground.ts";
import type { Registration } from "../src/participant.ts";
import { startSampleParticipant } from "../src/participant.ts";
import type { TesterRole } from "../src/tester.ts";
import { Tester } from "../src/tester.ts";
import type { PlaygroundParts } from "../src/lab/scenarios.ts";
import type { ApiData, FlowMap, TransactionCache } from "../src/workbench/mapper.ts";
import { buildFlowMap, buildPendingStep, checkAnswer, nextStep, reduceApiDataList } from "../src/workbench/mapper.ts";
import type { FlowConfig } from "../src/workbench/flow.ts";
import { applyMutations, directivesOf, issuerScript, loadDirectives, setUpBefore, unplayable, withDirectives } from "../src/workbench/directives.ts";
import type { Exchange } from "@ondc-fd/fd-edge";
import { judge } from "../src/workbench/judge.ts";
import { BUILDER_GROUPS } from "../src/workbench/builders/index.ts";
import { CHECKS } from "../src/workbench/checks/index.ts";
import type { JvalTest } from "../src/workbench/jval.ts";
import { evaluate, runTests } from "../src/workbench/jval.ts";
import { parse as parseYaml } from "yaml";
import { loadTemplates } from "@ondc-fd/fd-templates";
import { buildFd } from "../../../tools/fd-build/src/build.ts";

const routes = loadRouteTable().routes;
/** The flows as the config service serves them (what a website session carries): no directives. */
const flows = (JSON.parse(readFileSync(new URL("./fixtures/fd-flows.json", import.meta.url), "utf8")) as { flows: FlowConfig[] }).flows;
/** FD's build of fd/spec, as `npm run fd:load` puts it in automation-db. */
const built = buildFd(fileURLToPath(new URL("../../../spec", import.meta.url)), routes, loadTemplates()).build;
const buildFlows = built["x-flows"] as { id: string; config: unknown }[];
const directives = directivesOf(buildFlows);
const booking = flows.find((f) => f.id === "fd_booking")!;

/**
 * Test-only flows (not in fd/spec): every builder no build flow uses yet, played end to end in both
 * roles. Step ids, owners and pairs are worked out as the build does.
 */
function testFlow(id: string, description: string, actions: string[]): FlowConfig {
  const n: Record<string, number> = {};
  const keys = actions.map((a) => `${a}_${(n[a] = (n[a] ?? 0) + 1)}`);
  const sender = new Map(routes.map((r) => [r.action, r.sender]));
  return {
    id,
    description,
    tags: ["WORKBENCH", "INVESTOR-UNDER-TEST", "ISSUER-UNDER-TEST"],
    sequence: actions.map((type, i) => ({ key: keys[i]!, type, owner: sender.get(type) === "DEPOSIT_ISSUER" ? "BPP" : "BAP", unsolicited: false, pair: actions[i + 1] === `on_${type}` ? keys[i + 1]! : null, description: type, expect: i === 0, repeat: 1 })),
  };
}
const JOURNEY = booking.sequence.map((s) => s.type).filter((t) => t !== "application_read");
const testFlows: FlowConfig[] = [
  testFlow("wb_after_booking", "Every investor-app read and request after booking, and the issuer's lifecycle and grievance webhooks", [
    ...JOURNEY,
    "application_resume",
    "portfolio_query",
    "deposit_read",
    "deposit_accrual_read",
    "on_lifecycle_event",
    "deposit_events_read",
    "document_list",
    "servicing_request_preview",
    "servicing_request_create",
    "on_servicing_request",
    "servicing_request_read",
    "grievance_raise",
    "on_grievance_raise",
    "grievance_read",
    "on_grievance_status",
    "on_grievance_status",
    "grievance_update",
    "on_grievance_update",
  ]),
  // Discovery is at the index, so only an investor app is under test in it.
  { ...testFlow("wb_discovery", "Discovery at the index: query, then the scheme, rate card and capability profile it lists", ["discovery_schemes_query", "discovery_scheme_read", "discovery_ratecard_read", "discovery_capability_read"]), tags: ["WORKBENCH", "INVESTOR-UNDER-TEST"] },
  testFlow("wb_sla", "The VKYC window passes: the issuer escalates its own SLA breach, and the investor app escalates the same", [
    ...flows.find((f) => f.id === "fd_vkyc_window_lapsed")!.sequence.map((s) => s.type).slice(0, 21),
    "on_sla_escalation",
    "sla_escalation",
  ]),
];
/** What the end-to-end runs play: the build's flows and the test-only ones. */
const runnable = [...flows, ...testFlows];
const api = (action: string, messageId: string, response: unknown, timestamp: string): ApiData => ({ entryType: "API", action, payloadId: `${action}-${messageId}`, messageId, response, timestamp });
const txOf = (subscriberType: "BAP" | "BPP", apiList: ApiData[]): TransactionCache => ({ flowId: "fd_booking", latestAction: "", latestTimestamp: "", subscriberType, messageIds: [], apiList });
const ACK = { message: { ack: { status: "ACK" } } };

describe("the workbench's layout (one file per action group, one per check kind)", () => {
  it("every action the investor app sends has a builder, in its action group's file", () => {
    const sent = routes.filter((r) => r.sender === "INVESTOR_APP");
    for (const r of sent) assert.ok(BUILDER_GROUPS[r.actionGroup]?.[r.action], `${r.action}: no builder in builders/${r.actionGroup.toLowerCase()}.ts`);
    const known = new Set(sent.map((r) => r.action));
    for (const [group, builders] of Object.entries(BUILDER_GROUPS)) for (const action of Object.keys(builders)) assert.ok(known.has(action), `builders/${group.toLowerCase()}.ts: ${action} is not an action the investor app sends`);
  });
  it("the config service's flows (the fixture) are the FD build's flows, step for step, with their tags", () => {
    const stepsOf = (cfg: unknown) => ((cfg as { steps?: { action_id: string }[] }).steps ?? []).map((x) => x.action_id);
    const fromBuild = Object.fromEntries(buildFlows.map((f) => [f.id, { steps: stepsOf(f.config), tags: [...((f as { tags?: string[] }).tags ?? [])].sort() }]));
    const fromFixture = Object.fromEntries(flows.map((f) => [f.id, { steps: f.sequence.map((x) => x.key), tags: [...(f.tags ?? [])].sort() }]));
    const refresh = "after npm run fd:load: curl -s 'http://localhost:5556/ui/flow?domain=ONDC:FIS14:FD&version=0.1.4&usecase=FIXED%20DEPOSIT' | node -e 'let s=\"\";process.stdin.on(\"data\",d=>s+=d).on(\"end\",()=>process.stdout.write(JSON.stringify(JSON.parse(s).data)))' > apps/playground/test/fixtures/fd-flows.json";
    assert.deepEqual(fromFixture, fromBuild, `test/fixtures/fd-flows.json is not the current build's flows; refresh it ${refresh}`);
  });
  it("each check kind is listed once", () => {
    assert.deepEqual(CHECKS.map((c) => c.name), ["replay", "refusals", "states", "declared", "terms"]);
  });
});

describe("the dependency rule (the website path never depends on the standalone playground)", () => {
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith(".ts") ? [join(d, e.name)] : []));
  /** The core: the website's path and the test participant. Only playground.ts (the composition root), cli.ts and lab/ may use lab/. */
  const core = [...files(join(src, "workbench")), ...files(join(src, "http")), ...["registration.ts", "state.ts", "tester.ts", "tester-ui.ts"].map((f) => join(src, f))];
  const FORBIDDEN = [/from "(\.\.?\/)+lab\//, /from "(\.\.?\/)+(playground|cli)\.ts"/, /import \{[^}]*\} from "@ondc-fd\/fd-(judge|certification)"/];
  /** workbench/ may not even name their types. */
  const WORKBENCH_FORBIDDEN = /from "@ondc-fd\/fd-(judge|certification)"/;
  const SCENARIOS_ALLOWED = new Set(["Messenger", "Counterparty", "Endpoint", "SendOptions"]);
  it("the core imports nothing from lab/, the composition root or the CLI, no judge, and only the messenger from fd-scenarios", () => {
    const broken: string[] = [];
    for (const f of core) {
      const text = readFileSync(f, "utf8");
      const rel = f.slice(src.length);
      for (const re of FORBIDDEN) if (re.test(text)) broken.push(`${rel}: ${re}`);
      if (rel.startsWith("workbench") && WORKBENCH_FORBIDDEN.test(text)) broken.push(`${rel}: ${WORKBENCH_FORBIDDEN}`);
      for (const m of text.matchAll(/import (?:type )?\{([^}]*)\} from "@ondc-fd\/fd-scenarios"/g)) {
        for (const name of m[1]!.split(",").map((x) => x.trim()).filter(Boolean)) if (!SCENARIOS_ALLOWED.has(name)) broken.push(`${rel}: imports ${name} from fd-scenarios`);
      }
    }
    assert.deepEqual(broken, []);
  });
});

describe("the flow state, by the mock service's rules", () => {
  it("pending steps: WAITING beyond the cursor; LISTENING when the participant owns the next step; RESPONDING when the workbench does", () => {
    const step = booking.sequence[0]!; // consent_grant, owner BAP
    assert.equal(buildPendingStep(step, 0, false, "BAP", "AVAILABLE")[0]!.status, "WAITING");
    assert.equal(buildPendingStep(step, 0, true, "BAP", "AVAILABLE")[0]!.status, "LISTENING");
    assert.equal(buildPendingStep(step, 0, true, "BAP", "WORKING")[0]!.status, "LISTENING");
    assert.equal(buildPendingStep(step, 0, true, "BPP", "AVAILABLE")[0]!.status, "RESPONDING");
    const unsolicited = { ...step, unsolicited: true };
    assert.deepEqual(buildPendingStep(unsolicited, 0, true, "BPP", "AVAILABLE").map((s) => [s.status, s.input]), [["INPUT-REQUIRED", []]]);
    assert.deepEqual(buildPendingStep(unsolicited, 0, true, "BPP", "WORKING").map((s) => s.status), ["RESPONDING"]);
  });

  it("history: in-order actions complete the sequence; an out-of-order or unknown one is a missed step", () => {
    const t = txOf("BAP", [
      api("consent_grant", "m1", { message: { consents: [] } }, "2026-11-28T10:00:00.000Z"),
      api("application_create", "m3", ACK, "2026-11-28T10:00:02.000Z"),
      api("quote_request", "m2", { message: { quote: {} } }, "2026-11-28T10:00:01.000Z"),
      api("deposit_read", "m4", { message: {} }, "2026-11-28T10:00:03.000Z"),
    ]);
    const map = buildFlowMap(t, booking, "AVAILABLE");
    assert.deepEqual(map.sequence.filter((s) => s.status === "COMPLETE").map((s) => s.actionId), ["consent_grant_1", "quote_request_1", "application_create_1"]);
    assert.deepEqual(map.missedSteps.map((s) => s.description), ["action not found in flow sequence"]);
    assert.equal(nextStep(map)!.actionId, "on_application_create_1");
    assert.equal(nextStep(map)!.status, "RESPONDING");
  });

  it("an answer is SUCCESS for an ACK or an FD result, ERROR for a NACK or an error", () => {
    assert.equal(checkAnswer(ACK), "SUCCESS");
    assert.equal(checkAnswer({ message: { quote: {} } }), "SUCCESS");
    assert.equal(checkAnswer({ message: { ack: { status: "NACK" } }, error: { code: "x" } }), "ERROR");
    assert.equal(checkAnswer({ error: { code: "x" } }), "ERROR");
    assert.equal(checkAnswer("not json"), "ERROR");
    const reduced = reduceApiDataList([api("on_payment_status", "m9", ACK, "t"), api("on_payment_status", "m9", ACK, "t")]);
    assert.equal(reduced.length, 1);
    assert.equal(reduced[0]!.payloads.length, 2);
  });
});


/** A correct message: the flow's checks find nothing and leave the step's status to the mock's rule; `kind` applied and passed. */
function passes(j: ReturnType<typeof judge>, kind: string) {
  assert.ok(j, "the check applied");
  assert.deepEqual(j.findings, []);
  assert.equal(j.subStatus, undefined);
  assert.ok(j.passed?.includes(kind), `${kind} in ${JSON.stringify(j.passed)}`);
}
describe("the flow's own checks on the participant's messages (L2)", () => {
  // confirm (sent stale, so it must be refused with FD-PROTOCOL-0011) → its callback; then a state webhook.
  const flow: FlowConfig = {
    id: "t",
    description: "t",
    sequence: [
      { key: "application_confirm_1", type: "application_confirm", owner: "BAP", unsolicited: false, pair: "on_application_confirm_1", scenario: { staleVersion: true } },
      { key: "on_application_confirm_1", type: "on_application_confirm", owner: "BPP", unsolicited: false, pair: null },
      { key: "party_submit_1", type: "party_submit", owner: "BAP", unsolicited: false, pair: "on_party_submit_1" },
      { key: "on_party_submit_1", type: "on_party_submit", owner: "BPP", unsolicited: false, pair: null },
      { key: "on_application_state_change_1", type: "on_application_state_change", owner: "BPP", unsolicited: false, pair: null, scenario: { userInputs: { state: "VERIFICATION_PENDING" } } },
    ],
  };
  const tx = (...actions: string[]): TransactionCache => ({ flowId: "t", latestAction: "", latestTimestamp: "", subscriberType: "BPP", messageIds: [], apiList: actions.map((a, i) => api(a, `m${i}`, ACK, `2026-11-30T10:00:0${i}.000Z`)) });
  const inbound = (action: string, message: JsonObject): Exchange => ({ seq: 1, at: "", direction: "in", action, method: "POST", url: "", status: 200, requestBody: JSON.stringify({ context: { action }, message }), responseBody: JSON.stringify(ACK), findings: [] }) as unknown as Exchange;
  const app = { applicationId: "A", version: 3, state: "FUNDING_PENDING" };

  it("issuer under test: a request sent to be refused must get exactly that code, with what the code must carry", () => {
    const before = tx("application_confirm");
    passes(judge(flow, before, inbound("on_application_confirm", { application: app, error: { code: "FD-PROTOCOL-0011", reference: "3" } }), "BPP"), "refusals");
    assert.match(judge(flow, before, inbound("on_application_confirm", { application: { ...app, state: "FUNDING_PENDING" } }), "BPP")!.findings[0]!, /refused with FD-PROTOCOL-0011; the issuer accepted it/);
    assert.match(judge(flow, before, inbound("on_application_confirm", { application: app, error: { code: "FD-PRODUCT-0011" } }), "BPP")!.findings[0]!, /refused it with FD-PRODUCT-0011/);
    assert.match(judge(flow, before, inbound("on_application_confirm", { application: app, error: { code: "FD-PROTOCOL-0011", reference: "2" } }), "BPP")!.findings[0]!, /current version 3 in reference/);
  });

  it("issuer under test: a correct request must not be refused; a webhook must state the state its step names", () => {
    const j = judge(flow, tx("application_confirm", "on_application_confirm", "party_submit"), inbound("on_party_submit", { application: app, error: { code: "FD-IDENTITY-0011", message: "no" } }), "BPP");
    assert.equal(j?.subStatus, "ERROR");
    assert.match(j!.findings[0]!, /refused a correct party_submit with FD-IDENTITY-0011/);
    const all = tx("application_confirm", "on_application_confirm", "party_submit", "on_party_submit");
    assert.match(judge(flow, all, inbound("on_application_state_change", { application: { ...app, state: "FUNDED" } }), "BPP")!.findings[0]!, /expects the application VERIFICATION_PENDING; the issuer states FUNDED/);
    passes(judge(flow, all, inbound("on_application_state_change", { application: { ...app, state: "VERIFICATION_PENDING" } }), "BPP"), "states");
  });

  it("declared checks (expect): a path equal to a value, present, absent", () => {
    const f: FlowConfig = { id: "t", description: "t", sequence: [{ key: "on_deposit_booked_1", type: "on_deposit_booked", owner: "BPP", unsolicited: false, pair: null, scenario: { expect: ['$.message.deposit.state = "BOOKED"', "$.message.deposit.depositId present", "$.message.error absent"] } }] };
    const t: TransactionCache = { flowId: "t", latestAction: "", latestTimestamp: "", subscriberType: "BPP", messageIds: [], apiList: [] };
    passes(judge(f, t, inbound("on_deposit_booked", { deposit: { depositId: "D1", state: "BOOKED" } }), "BPP"), "declared");
    const j = judge(f, t, inbound("on_deposit_booked", { deposit: { state: "ACTIVE" }, error: { code: "x" } }), "BPP")!;
    assert.deepEqual(j.findings.map((x) => x.replace(/^on_deposit_booked_1: /, "")), ['$.message.deposit.state must be "BOOKED"; it is "ACTIVE"', "$.message.deposit.depositId must be present", '$.message.error must be absent; it is {"code":"x"}']);
  });

  it("the terms hash (always checked): a quote matches its own termsDigest; every quoteDigest is its quote's", () => {
    const quote = structuredClone(((loadTemplates().templates["quote_request"]!.response!.body as JsonObject)["message"] as JsonObject)["quote"]) as JsonObject;
    const digest = String((quote["termsDigest"] as JsonObject)["value"]);
    const f: FlowConfig = { id: "t", description: "t", sequence: [{ key: "on_application_create_1", type: "on_application_create", owner: "BPP", unsolicited: false, pair: null, scenario: { termsMatchQuote: true } }] };
    const t: TransactionCache = { flowId: "t", latestAction: "", latestTimestamp: "", subscriberType: "BPP", messageIds: [], apiList: [api("quote_request", "q1", { message: { quote } }, "2026-11-30T10:00:00.000Z")] };
    const app = (d: string) => inbound("on_application_create", { application: { applicationId: "A", quoteId: String(quote["quoteId"]), quoteDigest: { algorithm: "BLAKE2B-512-JCS", value: d } } });
    passes(judge(f, t, app(digest), "BPP"), "terms");
    assert.match(judge(f, t, app("not-the-digest"), "BPP")!.findings[0]!, /\/message\/application\/quoteDigest is not the termsDigest of quote/);
    assert.match(judge(f, t, inbound("on_application_create", { application: { applicationId: "A" } }), "BPP")!.findings[0]!, /carries no quote or quoteDigest/);
    const tampered = structuredClone(quote);
    (tampered["termsDigest"] as JsonObject)["value"] = "AAAA";
    const g: FlowConfig = { id: "t", description: "t", sequence: [{ key: "quote_request_1", type: "quote_request", owner: "BAP", unsolicited: false, pair: null }] };
    const sent = { seq: 1, at: "", direction: "out", action: "quote_request", method: "POST", url: "", status: 200, requestBody: JSON.stringify({ context: { message_id: "m1" } }), responseBody: JSON.stringify({ message: { quote: tampered } }), findings: [] } as unknown as Exchange;
    assert.match(judge(g, { ...t, apiList: [] }, sent, "BPP")!.findings[0]!, /termsDigest is not the hash of its terms/);
  });

  it("a replayed request gets the original answer, unchanged", () => {
    const f: FlowConfig = { id: "t", description: "t", sequence: [
      { key: "nominee_register_1", type: "nominee_register", owner: "BAP", unsolicited: false, pair: null },
      { key: "nominee_register_2", type: "nominee_register", owner: "BAP", unsolicited: false, pair: null, scenario: { retry: true } },
    ] };
    const original = { message: { ack: { status: "ACK" } }, context: { message_id: "m1", timestamp: "T1" } };
    const t: TransactionCache = { flowId: "t", latestAction: "", latestTimestamp: "", subscriberType: "BPP", messageIds: [], apiList: [api("nominee_register", "m1", original, "2026-11-30T10:00:00.000Z")] };
    const replay = (answer: unknown) => ({ seq: 2, at: "", direction: "out", action: "nominee_register", method: "POST", url: "", status: 202, edit: "replay: the same message_id and bytes", requestBody: JSON.stringify({ context: { message_id: "m1" } }), responseBody: JSON.stringify(answer), findings: [] }) as unknown as Exchange;
    passes(judge(f, t, replay({ context: { timestamp: "T1", message_id: "m1" }, message: { ack: { status: "ACK" } } }), "BPP"), "replay");
    assert.match(judge(f, t, replay({ message: { ack: { status: "ACK" } }, context: { message_id: "m1", timestamp: "T2" } }), "BPP")!.findings[0]!, /got a different answer from the original/);
  });

  it("investor app under test: a request its step expects refused is a SUCCESS when the workbench issuer refused it with that code", () => {
    const f: FlowConfig = { id: "t", description: "t", sequence: [{ key: "quote_read_1", type: "quote_read", owner: "BAP", unsolicited: false, pair: null, scenario: { expectError: "FD-PROTOCOL-9111" } }] };
    const req = (answer: JsonObject): Exchange => ({ seq: 1, at: "", direction: "in", action: "quote_read", method: "GET", url: "", status: 200, requestBody: "", responseBody: JSON.stringify(answer), findings: [] }) as unknown as Exchange;
    const t: TransactionCache = { flowId: "t", latestAction: "", latestTimestamp: "", subscriberType: "BAP", messageIds: [], apiList: [] };
    assert.deepEqual(judge(f, t, req({ message: { ack: { status: "NACK" } }, error: { code: "FD-PROTOCOL-9111" } }), "BAP"), { step: "quote_read_1", subStatus: "SUCCESS", findings: [], passed: ["refusals"] });
    assert.match(judge(f, t, req({ message: { quote: {} } }), "BAP")!.findings[0]!, /expects this request to be refused with FD-PROTOCOL-9111; it was accepted/);
  });
});

/** FD's L1 rules (fd/spec/validations, generated from the protocol). */
const RULES = (parseYaml(readFileSync(new URL("../../../spec/validations/index.yaml", import.meta.url), "utf8"), { maxAliasCount: -1 }) as { _TESTS_: Record<string, JvalTest[]> })._TESTS_;

describe("FD's L1 rules (JVAL, as every domain's build writes them)", () => {
  it("the evaluator: presence, values, formats, skips, groups and expressions", () => {
    const p = { context: { action: "x" }, message: { parties: [{ id: "A" }, {}], amount: "12.50" } };
    assert.equal(evaluate("attr are present", { attr: "$.message.parties[*].id" }, p).ok, false);
    assert.equal(evaluate("attr are present", { attr: "$.message.parties[*].id" }, p).pointer, "/message/parties/1/id");
    assert.equal(evaluate("attr all in enumList", { attr: "$.context.action", enumList: ["x", "y"] }, p).ok, true);
    assert.equal(evaluate("attr follow regex reg", { attr: "$.message.amount", reg: ["^\\d+\\.\\d{2}$"] }, p).ok, true);
    assert.equal(evaluate("!(attr are present) || attr all in enumList", { attr: "$.message.nothing", enumList: [] }, p).ok, true);
    const fails = runTests([{ _NAME_: "G", _RETURN_: [{ _NAME_: "A", attr: "$.message.missing", _RETURN_: "attr are present" }, { _NAME_: "B", attr: "$.message.missing", _CONTINUE_: "!(attr are present)", _RETURN_: "attr all in enumList", enumList: [] }] }], p);
    assert.deepEqual(fails, [{ name: "G > A", pointer: "/message/missing", rule: "attr are present" }]);
  });

  it("every action with a body has rules: its context, then required fields, values and formats", () => {
    for (const r of routes) {
      const tests = RULES[r.action];
      assert.ok(tests, r.action);
      if (r.method === "GET") assert.deepEqual(tests, [], r.action);
      else assert.equal(tests[0]!._NAME_, `${r.action.toUpperCase()}_CONTEXT`, r.action);
    }
  });

  it("the rules catch a broken message: a missing required field, a value not allowed, a wrong format", () => {
    const body = structuredClone(loadTemplates().templates["application_create"]!.request!.body) as { context: JsonObject; message: { application: JsonObject } };
    assert.deepEqual(runTests(RULES["application_create"]!, body), []);
    delete body.message.application["quoteId"];
    body.message.application["state"] = "NOT_A_STATE";
    body.context["action"] = "quote_request";
    const names = runTests(RULES["application_create"]!, body).map((f) => f.name);
    assert.ok(names.some((n) => n.endsWith("REQUIRED_MESSAGE_APPLICATION_QUOTE_ID")), names.join(" | "));
    assert.ok(names.some((n) => n.endsWith("VALID_MESSAGE_APPLICATION_STATE")), names.join(" | "));
    assert.ok(names.some((n) => n.endsWith("CONTEXT_ACTION")), names.join(" | "));
  });
});

describe("the FD build's flows", () => {
  it("the test participant runs a flow only in a role it is written for", () => {
    const t = new Tester({ parts: { evidence: { onRecord() {}, since: () => [] } } as unknown as PlaygroundParts, routes, flows, workbenchIssuer: "x" });
    assert.throws(() => t.start("fd_stale_version", "INVESTOR_APP", false), /fd_stale_version is not a flow for the investor app/);
    assert.throws(() => t.start("fd_quote_expired", "DEPOSIT_ISSUER", false), /fd_quote_expired is not a flow for the issuer/);
    assert.equal(t.start("fd_booking", "INVESTOR_APP", false).flowId, "fd_booking");
  });

  it("13 flows; every step is an FD action owned by its sender", () => {
    assert.equal(flows.length, 13);
    const byAction = new Map(routes.map((r) => [r.action, r]));
    for (const f of flows) {
      for (const s of f.sequence) {
        const r = byAction.get(s.type);
        assert.ok(r, `${f.id}: ${s.type} is not an FD action`);
        assert.equal(s.owner, r.sender === "DEPOSIT_ISSUER" ? "BPP" : "BAP", `${f.id}: ${s.key}`);
      }
    }
  });

  it("the build's 17 directives each name a step of the session's flow, and the workbench can play every one", () => {
    const count = Object.values(directives).reduce((n, d) => n + Object.keys(d).length, 0);
    assert.equal(count, 17);
    for (const [flowId, steps] of Object.entries(directives)) {
      const f = flows.find((x) => x.id === flowId);
      assert.ok(f, flowId);
      for (const key of Object.keys(steps)) assert.ok(f.sequence.some((s) => s.key === key), `${flowId}: ${key}`);
    }
    for (const f of withDirectives(flows, directives)) assert.deepEqual(unplayable(f), [], f.id);
  });

  it("what the directives set up: the quote expires before the confirm whose callback expects QUOTE_EXPIRED; on_kyc_initiate is held when it must arrive late", () => {
    const joined = withDirectives(flows, directives);
    const flow = (id: string) => joined.find((f) => f.id === id)!;
    assert.equal(setUpBefore(flow("fd_quote_expired"), "application_confirm_1"), "expireQuote");
    assert.equal(setUpBefore(flow("fd_booking"), "application_confirm_1"), undefined);
    assert.ok(issuerScript(flow("fd_out_of_order")).holdKycCallbackMs! > 0);
    assert.deepEqual(issuerScript(flow("fd_booking")), {});
    // A flow file asking for something the workbench cannot play is refused, not ignored.
    const bad = structuredClone(flow("fd_booking"));
    bad.sequence[1]!.scenario = { staleVersion: true, mutate: ["message.x=1"] };
    assert.equal(unplayable(bad).length, 2);
  });

  it("a mutation sets the value at its path, and refuses a path the message does not have", () => {
    const body = { message: { parties: [{ identifiers: [{ type: "PAN", value: "ABCDE1234F" }] }] } };
    applyMutations(body, ['$.message.parties[0].identifiers[0].value="ABCPX9999Z"']);
    assert.equal(body.message.parties[0]!.identifiers[0]!.value, "ABCPX9999Z");
    assert.throws(() => applyMutations(body, ['$.message.nominees[0].name="x"']), /path the message does not have/);
  });

  it("the directives are read from FD's build in automation-db (GET /protocol-specs/specs/<domain>/<version>?include=flows)", async () => {
    let asked = "";
    const server = createHttpServer((req, res) => {
      asked = `${req.url} ${req.headers["x-api-key"]}`;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ flows: buildFlows.map((f) => ({ flowId: f.id, domain: "ONDC:FIS14:FD", version: "0.1.4", config: f.config })) }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const got = await loadDirectives({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, apiKey: "k" }, "ONDC:FIS14:FD", "0.1.4");
      assert.equal(asked, "/protocol-specs/specs/ONDC%3AFIS14%3AFD/0.1.4?include=flows k");
      assert.deepEqual(got, directives);
    } finally {
      server.close();
    }
  });
});

describe("the engine's memory (pruned like the state it is kept in)", () => {
  it("forgets a transaction idle for 30 days, keeps a recent one, and keeps idle times across a restart", async () => {
    const { WorkbenchEngine, MAX_IDLE_MS } = await import("../src/workbench/engine.ts");
    const { Evidence } = await import("@ondc-fd/fd-edge");
    let now = 1_800_000_000_000;
    const make = () => new WorkbenchEngine({ redis: {} as never, parts: () => ({}) as never, evidence: new Evidence(), routes: [], directives: {}, now: () => now });
    const engine = make();
    const day = 24 * 3600 * 1000;
    engine.restore({
      format: 2,
      sessions: [], urlOfSigner: [],
      current: [["sub", "old"]],
      txOfObject: [["APP-1::sub", { sub: "sub", tx: "old" }], ["APP-2::sub", { sub: "sub", tx: "new" }]],
      carry: [["old", {}], ["new", {}]],
      lastSent: [["old::sub", "a_1"], ["new::sub", "b_1"]],
      prepared: ["old|a_1"],
      touched: [["old", now - MAX_IDLE_MS - day], ["new", now - day]],
    } as never);
    const snap = engine.snapshot() as unknown as Record<string, [string, unknown][]>;
    assert.deepEqual(snap["carry"]!.map(([k]) => k), ["new"]);
    assert.deepEqual(snap["lastSent"]!.map(([k]) => k), ["new::sub"]);
    assert.deepEqual(snap["txOfObject"]!.map(([k]) => k), ["APP-2::sub"]);
    assert.deepEqual(snap["current"], []);
    assert.deepEqual(snap["prepared"], []);
    // A snapshot written before idle times were kept: everything counts as touched at restore.
    const older = make();
    older.restore({ format: 2, sessions: [], urlOfSigner: [], current: [], txOfObject: [], carry: [["x", {}]], lastSent: [], prepared: [] } as never);
    now += MAX_IDLE_MS - day;
    assert.deepEqual((older.snapshot() as unknown as Record<string, [string, unknown][]>)["carry"]!.map(([k]) => k), ["x"]);
  });
});

// ── end to end ────────────────────────────────────────────────────────────────────────────

/** A Redis for the test: GET, SET (EX), DEL, AUTH, SELECT, over RESP2, like the website's. */
function fakeRedis(): Promise<{ server: Server; url: string; data: Map<string, string> }> {
  const data = new Map<string, string>();
  const server = createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const parsed = parseCommand(buf);
        if (!parsed) break;
        buf = buf.subarray(parsed.used);
        const [cmd, ...args] = parsed.args;
        const c = (cmd ?? "").toUpperCase();
        if (c === "GET") {
          const v = data.get(args[0]!);
          sock.write(v === undefined ? "$-1\r\n" : `$${Buffer.byteLength(v)}\r\n${v}\r\n`);
        } else if (c === "SET") {
          data.set(args[0]!, args[1]!);
          sock.write("+OK\r\n");
        } else if (c === "DEL") {
          sock.write(`:${data.delete(args[0]!) ? 1 : 0}\r\n`);
        } else sock.write("+OK\r\n");
      }
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `redis://127.0.0.1:${(server.address() as { port: number }).port}/0`, data })));
}
function parseCommand(buf: Buffer): { args: string[]; used: number } | undefined {
  if (buf.length === 0 || buf[0] !== 0x2a) return undefined;
  let i = buf.indexOf("\r\n");
  if (i < 0) return undefined;
  const n = Number(buf.subarray(1, i).toString());
  let pos = i + 2;
  const args: string[] = [];
  for (let k = 0; k < n; k++) {
    i = buf.indexOf("\r\n", pos);
    if (i < 0) return undefined;
    const len = Number(buf.subarray(pos + 1, i).toString());
    if (buf.length < i + 2 + len + 2) return undefined;
    args.push(buf.subarray(i + 2, i + 2 + len).toString());
    pos = i + 2 + len + 2;
  }
  return { args, used: pos };
}

/** An automation-db for the test: the payloads the engine stores, FD's L1 rules, and the reports saved. */
function fakeDb(): Promise<{ server: ReturnType<typeof createHttpServer>; url: string; payloads: Map<string, JsonObject>; reports: Map<string, JsonObject>; analytics: Map<string, JsonObject>; keys: Set<string> }> {
  const payloads = new Map<string, JsonObject>();
  const reports = new Map<string, JsonObject>();
  const analytics = new Map<string, JsonObject>();
  const keys = new Set<string>();
  const server = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      keys.add(String(req.headers["x-api-key"]));
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as JsonObject) : {};
      const path = new URL(req.url ?? "/", "http://x").pathname;
      const send = (status: number, b: unknown) => {
        res.statusCode = status;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(b));
      };
      if (req.method === "POST" && path === "/payload") return payloads.set(String(body["payloadId"]), body), send(200, {});
      if (req.method === "POST" && path === "/payload/ids") {
        const found = (body["payload_ids"] as string[]).map((id) => payloads.get(id)).filter(Boolean);
        return found.length ? send(200, { payloads: found }) : send(404, "Payloads not found");
      }
      if (req.method === "GET" && path.startsWith("/protocol-specs/specs/")) return send(200, { validations: { validations: { _TESTS_: RULES } } });
      if (req.method === "POST" && path.startsWith("/report/")) return reports.set(decodeURIComponent(path.slice("/report/".length)), body), send(200, {});
      const a = /^\/api\/sessions\/([^/]+)\/analytics$/.exec(path);
      if (req.method === "POST" && a) return analytics.set(decodeURIComponent(a[1]!), body), send(200, {});
      send(404, {});
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, payloads, reports, analytics, keys })));
}

let db: Awaited<ReturnType<typeof fakeDb>>;
let redis: Awaited<ReturnType<typeof fakeRedis>>;
let wb: Playground;
let wbDir: string;
let np: Playground;
let registration: Registration;
let tester: Tester;

const wbCall = async (method: string, path: string, body?: unknown) => {
  const r = await request({ method, url: `${wb.origin}/control/workbench${path}`, insecureTls: true, timeoutMs: 30_000, headers: { "content-type": "application/json", "x-fd-control-token": wb.controlToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return JSON.parse(r.body || "{}") as JsonObject;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the website's Generate Report sends for one completed flow; the report and what the flow cards flag. */
async function reportOf(sessionId: string, flowId: string) {
  const r = await wbCall("POST", `/report?sessionId=${encodeURIComponent(sessionId)}&user_id=u-1`, { [flowId]: [], flow_summary: { REPORTABLE: { total: 1, completed: 1 } } });
  const html = String(r["html"]);
  const cards = html.slice(html.indexOf("Flow ID:"));
  const flagged = [...cards.matchAll(/<li class="result-item failed"><span class="icon fail">✘<\/span>([^<]*)<\/li>/g)].map((m) => m[1]!);
  const passed = [...cards.matchAll(/<li class="result-item passed">/g)].length;
  const messages = [...cards.matchAll(/<div class="api-header">/g)].length;
  return { flowResults: r["flowResults"] as Record<string, string>, html, flagged, passed, messages };
}
let sessions = 0;

/** What the website does: a session for the participant's role, with the flows from the config service. */
function openSession(role: TesterRole, sessionDifficulty?: JsonObject): string {
  const card = registration.cards.find((c) => c.role === role)!;
  const sessionId = `session-${++sessions}`;
  const session = { transactionIds: [], flowMap: {}, npType: role === "INVESTOR_APP" ? "BAP" : "BPP", domain: "ONDC:FIS14:FD", version: "0.1.4", subscriberId: card.subscriber_id, subscriberUrl: card.subscriber_url, usecaseId: "FIXED DEPOSIT", flowConfigs: Object.fromEntries(runnable.map((f) => [f.id, f])), ...(sessionDifficulty ? { sessionDifficulty } : {}) };
  redis.data.set(sessionId, JSON.stringify(session));
  return sessionId;
}

/** Runs `flowId` with the participant as `role`, as a tester does on the website, until it is complete. */
interface Ran {
  sessionId: string;
  map: FlowMap;
  /** Every message of the flow, as the workbench saw it, in order. */
  messages: Seen[];
  /** Every message the workbench saw during the run (flows run one at a time), GETs on deposits and the index too. */
  all: Seen[];
}
interface Seen {
  direction: string;
  action: string;
  status: number | null;
  messageId?: string;
  req: JsonObject;
  res: JsonObject;
  raw: string;
  answer: string;
  findings: string[];
}
const parseJson = (t: string): JsonObject => {
  try {
    return JSON.parse(t) as JsonObject;
  } catch {
    return {};
  }
};

async function runFlow(flowId: string, role: TesterRole, sessionDifficulty?: JsonObject): Promise<Ran> {
  const since = wb.evidence.since(0).at(-1)?.seq ?? 0;
  const sessionId = openSession(role, sessionDifficulty);
  const flow = runnable.find((f) => f.id === flowId)!;
  let tx: string;
  if (role === "DEPOSIT_ISSUER") {
    tester.start(flowId, role, true); // armed: it joins the workbench's transaction
    tx = randomUUID();
    const r = await wbCall("POST", "/mock/flows/new", { session_id: sessionId, flow_id: flowId, transaction_id: tx });
    assert.equal(r["success"], true, JSON.stringify(r));
  } else {
    const r = await wbCall("POST", "/mock/flows/new", { session_id: sessionId, flow_id: flowId });
    assert.equal(r["message"], "Mock Service is now listening for the next action", JSON.stringify(r));
    tx = tester.start(flowId, role, true).tx!;
  }
  try {
    const map = await settle(sessionId, flowId, role, tx, flow);
    const s = JSON.parse(redis.data.get(sessionId)!) as { flowMap: Record<string, string> };
    const flowTx = s.flowMap[flowId]!;
    const all = wb.evidence.since(since);
    const apps = new Set<string>();
    for (const e of all) if (e.transactionId === flowTx) for (const b of [parseJson(e.requestBody), parseJson(e.responseBody)]) {
      const id = ((b["fdEnvelope"] as JsonObject | undefined)?.["correlation"] as JsonObject | undefined)?.["applicationId"];
      if (typeof id === "string") apps.add(id);
    }
    const seen = (e: (typeof all)[number]): Seen => ({ direction: e.direction, action: e.action!, status: e.status, ...(e.messageId ? { messageId: e.messageId } : {}), req: parseJson(e.requestBody), res: parseJson(e.responseBody), raw: e.requestBody, answer: e.responseBody, findings: e.findings.filter((f) => f.severity === "error").map((f) => `${f.code}: ${f.message}`) });
    const messages = all.filter((e) => e.action && (e.transactionId === flowTx || (e.method === "GET" && [...apps].some((id) => e.url.includes(`/${id}`))))).map(seen);
    return { sessionId, map, messages, all: all.filter((e) => e.action).map(seen) };
  } finally {
    // A tester's next flow starts clean: no armed run, no expectation left waiting.
    for (const r of tester.list()) if (r.flowId === flowId && r.role === role) tester.remove(r.id);
    redis.data.delete(registration.cards.find((c) => c.role === role)!.subscriber_url);
  }
}

async function settle(sessionId: string, flowId: string, role: TesterRole, tx: string, flow: FlowConfig): Promise<FlowMap> {
  const until = Date.now() + 60_000;
  let map: FlowMap | undefined;
  while (Date.now() < until) {
    await sleep(100);
    const s = JSON.parse(redis.data.get(sessionId)!) as { flowMap: Record<string, string> };
    if (!s.flowMap[flowId]) continue;
    map = (await wbCall("GET", `/mock/flows/current-status?session_id=${sessionId}&transaction_id=${s.flowMap[flowId]}`)) as unknown as FlowMap;
    if (map.sequence?.every((x) => x.status === "COMPLETE")) break;
  }
  assert.ok(map?.sequence, `${flowId}: no flow state (tx ${tx})`);
  const pending = map.sequence.filter((x) => x.status !== "COMPLETE").map((x) => `${x.actionId}:${x.status}`);
  const run = tester.list().find((r) => r.flowId === flowId && r.role === role && (role === "INVESTOR_APP" ? r.tx === tx : true));
  const seen = run ? tester.view(run.id) : undefined;
  assert.deepEqual(pending, [], `${flowId} as ${role}: not complete; tester errors: ${JSON.stringify(run?.errors)}; tester next: ${JSON.stringify(seen?.next)}; tester last: ${JSON.stringify(seen?.exchanges.slice(-4).map((x) => `${x.direction} ${x.action} ${x.status} ${x.code ?? ""} ${x.findings.join("; ")}`))}`);
  assert.deepEqual(map.missedSteps.map((x) => `${x.actionId}: ${x.description}`), [], `${flowId} as ${role}: missed steps`);
  assert.equal(map.sequence.length, flow.sequence.length);
  // A correct participant passes the flow's own checks: every step SUCCESS, nothing found.
  const failed = map.sequence.filter((x) => x.payloads?.subStatus !== "SUCCESS").map((x) => `${x.actionId}: ${x.payloads?.subStatus} ${(x.payloads?.findings ?? []).join("; ")}`);
  assert.deepEqual(failed, [], `${flowId} as ${role}: steps failed the flow's checks`);
  return map;
}

// ── golden snapshots: what a flow does must not change when the code is restructured ──────

const GOLDEN = new URL("./fixtures/golden/", import.meta.url);
/**
 * A flow's observable behaviour, without ids or times: each step's final status, and one line per
 * message (direction, action, HTTP status, error code, application state and version). Message lines
 * are sorted, since concurrent deliveries may land in any order. FD_GOLDEN_WRITE=1 rewrites them.
 */
function goldenOf(ran: Ran): { steps: string[]; messages: string[] } {
  const steps = ran.map.sequence.map((x) => `${x.actionId} ${x.status} ${x.payloads?.subStatus ?? ""}`.trim());
  const messages = ran.messages
    .map((m) => {
      const app = appOf(m);
      const code = errOf(m)?.["code"] ?? ((m.res["error"] as JsonObject | undefined)?.["code"]);
      return [m.direction, m.action, m.status ?? "-", code ?? "", app["state"] ?? "", app["version"] !== undefined ? `v${String(app["version"])}` : ""].join(" ").trim();
    })
    .sort();
  return { steps, messages };
}
function checkGolden(name: string, ran: Ran): void {
  const file = new URL(`${name}.json`, GOLDEN);
  const now = goldenOf(ran);
  if (process.env["FD_GOLDEN_WRITE"] || !existsSync(file)) {
    mkdirSync(GOLDEN, { recursive: true });
    writeFileSync(file, JSON.stringify(now, null, 2) + "\n");
    return;
  }
  assert.deepEqual(now, JSON.parse(readFileSync(file, "utf8")), `${name}: the flow's behaviour changed (golden snapshot)`);
}

// ── what each flow's description says happens ─────────────────────────────────────────────

const msgOf = (m: Seen) => (m.req["message"] ?? {}) as JsonObject;
const appOf = (m: Seen) => (msgOf(m)["application"] ?? (m.res["message"] as JsonObject | undefined)?.["application"] ?? {}) as JsonObject;
const errOf = (m: Seen) => (msgOf(m)["error"] ?? m.res["error"]) as JsonObject | undefined;
/** The `n`th (1-based) message of `action`, distinct by message_id (a redelivery is one). */
function nth(ms: Seen[], action: string, n = 1): Seen {
  const seen: Seen[] = [];
  for (const m of ms) if (m.action === action && !seen.some((x) => x.messageId === m.messageId && m.messageId !== undefined)) seen.push(m);
  const hit = seen[n - 1];
  assert.ok(hit, `no ${action} #${n} (got ${seen.length})`);
  return hit;
}
const noError = (m: Seen) => assert.equal(errOf(m), undefined, `${m.action}: ${JSON.stringify(errOf(m))}`);
const refundsOf = (m: Seen) => ((m.res["message"] as JsonObject)["refunds"] ?? []) as JsonObject[];

const OUTCOMES: Record<string, (ms: Seen[], role: TesterRole) => void> = {
  fd_booking: (ms) => {
    noError(nth(ms, "on_application_confirm"));
    assert.ok((msgOf(nth(ms, "on_deposit_booked"))["deposit"] as JsonObject)["depositId"]);
    assert.equal(appOf(nth(ms, "application_read")).state, "BOOKED");
  },
  fd_answer_times: (ms) => {
    for (const a of ["quote_request", "application_read", "kyc_status_read"]) {
      const answered = ms.filter((m) => m.action === a && m.status === 200 && !m.res["error"]);
      assert.equal(answered.length, a === "quote_request" ? 21 : 20, `${a}: ${answered.length} answered`);
    }
  },
  fd_stale_version: (ms) => {
    const err = errOf(nth(ms, "on_application_confirm", 1))!;
    assert.equal(err["code"], "FD-PROTOCOL-0011");
    assert.equal(String(err["reference"]), String(appOf(nth(ms, "application_read")).version), "error.reference is the current version");
    noError(nth(ms, "on_application_confirm", 2));
  },
  fd_party_conflict: (ms) => {
    const err = errOf(nth(ms, "on_party_submit", 2))!;
    assert.equal(err["code"], "FD-PROTOCOL-0012");
    assert.equal(err["fieldPath"], "/message/parties/0/identifiers/0/value");
  },
  fd_replaced_quote_digest: (ms) => {
    assert.ok(msgOf(nth(ms, "quote_request", 2))["previousQuoteId"], "the re-quote names the replaced quote");
    assert.equal(errOf(nth(ms, "on_application_confirm", 1))?.["code"], "FD-PRODUCT-0011");
    noError(nth(ms, "on_application_confirm", 2));
  },
  fd_replayed_request: (ms) => {
    const sent = ms.filter((m) => m.action === "nominee_register");
    assert.equal(sent.length, 2);
    assert.equal(sent[1]!.raw, sent[0]!.raw, "the replay is the same bytes");
    assert.equal(sent[1]!.answer, sent[0]!.answer, "the replay gets the original response");
    assert.equal(new Set(ms.filter((m) => m.action === "on_nominee_register").map((m) => m.messageId)).size, 1, "no new callback");
  },
  fd_quote_expired: (ms) => {
    assert.equal(errOf(nth(ms, "on_application_confirm", 1))?.["code"], "FD-PRODUCT-0007");
    assert.equal(appOf(nth(ms, "on_application_confirm", 1)).state, "QUOTE_EXPIRED");
    const requote = msgOf(nth(ms, "quote_request", 2));
    assert.ok(requote["previousQuoteId"]);
    noError(nth(ms, "on_application_confirm", 2));
    assert.equal(appOf(nth(ms, "on_application_confirm", 2)).applicationId, appOf(nth(ms, "on_application_confirm", 1)).applicationId, "the same application");
  },
  fd_document_rejected: (ms) => {
    const action = nth(ms, "on_action_required");
    assert.equal((msgOf(action)["actionRequired"] as JsonObject[])[0]!["actionType"], "RESUBMIT_DOCUMENT");
    const correction = nth(ms, "party_submit", 2);
    assert.equal(msgOf(correction)["isCorrection"], true);
    assert.equal(((correction.req["fdEnvelope"] as JsonObject)["correlation"] as JsonObject)["applicationVersion"], appOf(action).version, "on the version the action moved it to");
    noError(nth(ms, "on_party_submit", 2));
    assert.equal(appOf(nth(ms, "on_deposit_booked")).applicationId, appOf(action).applicationId);
  },
  fd_out_of_order: (ms) => {
    const status = ms.findIndex((m) => m.action === "on_kyc_status");
    const callback = ms.findIndex((m) => m.action === "on_kyc_initiate");
    assert.ok(status >= 0 && callback > status, "on_kyc_status overtakes on_kyc_initiate");
    const newer = Number(appOf(ms[status]!).version);
    assert.ok(newer > Number(appOf(ms[callback]!).version), "on_kyc_status is the newer snapshot");
    assert.equal(((nth(ms, "account_link").req["fdEnvelope"] as JsonObject)["correlation"] as JsonObject)["applicationVersion"], newer, "the app kept the highest version");
  },
  fd_redelivered_booking: (ms) => {
    const deliveries = ms.filter((m) => m.action === "on_deposit_booked");
    assert.equal(deliveries.length, 5);
    assert.equal(new Set(deliveries.map((m) => m.raw)).size, 1, "same bytes");
    assert.equal(new Set(deliveries.map((m) => `${m.status} ${m.answer.replace(/"timestamp":"[^"]*"/, "")}`)).size, 1, "acknowledged identically");
  },
  fd_cancelled_after_funding: (ms) => {
    assert.equal(appOf(nth(ms, "on_application_state_change")).state, "VERIFICATION_PENDING");
    assert.equal((msgOf(nth(ms, "on_action_required"))["actionRequired"] as JsonObject[])[0]!["actionType"], "COMPLETE_VKYC");
    assert.equal(appOf(nth(ms, "on_application_cancel")).state, "REFUND_PENDING");
    const refund = msgOf(nth(ms, "on_refund_status"))["refund"] as JsonObject;
    assert.deepEqual([refund["trigger"], refund["state"]], ["INVESTOR_CANCELLATION", "INITIATED"]);
    assert.deepEqual(refundsOf(nth(ms, "payment_read")).map((r) => [r["refundId"], r["state"]]), [[refund["refundId"], "INITIATED"]]);
  },
  fd_vkyc_window_lapsed: (ms) => {
    assert.equal(appOf(nth(ms, "on_application_state_change", 1)).state, "VERIFICATION_PENDING");
    assert.equal(appOf(nth(ms, "on_application_state_change", 2)).state, "REFUND_PENDING");
    const first = msgOf(nth(ms, "on_refund_status", 1))["refund"] as JsonObject;
    assert.deepEqual([first["trigger"], first["state"]], ["VKYC_WINDOW_LAPSED", "INITIATED"]);
    assert.deepEqual(refundsOf(nth(ms, "payment_read")).map((r) => r["state"]), ["INITIATED"]);
    const last = nth(ms, "on_refund_status", 2);
    assert.equal((msgOf(last)["refund"] as JsonObject)["state"], "COMPLETED");
    assert.equal(appOf(last).state, "REFUNDED");
  },
  fd_consent_withdrawn: (ms) => {
    noError(nth(ms, "on_consent_withdraw"));
  },
  wb_after_booking: (ms) => {
    const deposit = msgOf(nth(ms, "on_deposit_booked"))["deposit"] as JsonObject;
    const event = msgOf(nth(ms, "on_lifecycle_event"))["event"] as JsonObject;
    assert.equal(event["eventType"], "INTEREST_ACCRUED");
    assert.equal(event["depositId"], deposit["depositId"]);
    assert.ok(event["eventDate"]! >= deposit["valueDate"]!, `an accrual dated ${String(event["eventDate"])}, before the value date ${String(deposit["valueDate"])}`);
    noError(nth(ms, "on_servicing_request"));
    noError(nth(ms, "on_grievance_raise"));
    assert.equal((msgOf(nth(ms, "on_grievance_status", 1))["grievance"] as JsonObject)["state"], "IN_PROGRESS");
    const resolved = msgOf(nth(ms, "on_grievance_status", 2))["grievance"] as JsonObject;
    assert.equal(resolved["state"], "RESOLVED");
    assert.equal((resolved["resolution"] as JsonObject)["outcome"], "NO_ACTION_REQUIRED");
    assert.equal(resolved["subjectRef"], deposit["depositId"]);
    noError(nth(ms, "on_grievance_update"));
  },
  wb_sla: (ms) => {
    for (const action of ["on_sla_escalation", "sla_escalation"]) {
      const m = msgOf(nth(ms, action));
      assert.equal(m["subjectType"], "APPLICATION", action);
      assert.equal(m["state"], "VERIFICATION_PENDING", action);
      assert.ok(Date.parse(String(m["breachedAt"])) >= Date.parse(String(m["slaDeadline"])), `${action}: breached before the deadline`);
    }
  },
};

describe("end to end: each flow in each role it tests", { concurrency: false }, () => {
  before(async () => {
    redis = await fakeRedis();
    db = await fakeDb();
    wbDir = mkdtempSync(join(tmpdir(), "fd-wb-e2e-"));
    wb = await startPlayground({ stateDir: wbDir, port: 0, callbackDelayMs: 30, realisationDelayMs: 100, vkycWindowMs: 1500, workbench: { redisUrl: redis.url, directives, dbUrl: db.url, dbApiKey: "db-key" } });
    ({ np, registration } = await startSampleParticipant({ workbench: wb.origin, stateDir: mkdtempSync(join(tmpdir(), "fd-np-e2e-")), port: 0, callbackDelayMs: 30, realisationDelayMs: 100, vkycWindowMs: 1500, workbenchToken: wb.controlToken }));
    tester = new Tester({ parts: np.parts(), routes, flows: withDirectives(runnable, directives), workbenchIssuer: registration.workbenchIssuer, ...(registration.workbenchIndex ? { workbenchIndex: registration.workbenchIndex } : {}) });
  });
  after(async () => {
    await np?.close();
    await wb?.close();
    redis?.server.close();
    db?.server.close();
  });

  it("validates a pasted FD payload as the api-service does (test/<action>): ACK, or a NACK listing each problem at its path", async () => {
    const at = (action: string, body: unknown) => request({ method: "POST", url: `${wb.origin}/api-service/ONDC:FIS14:FD/0.1.4/test/${action}`, insecureTls: true, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => JSON.parse(r.body) as JsonObject);
    const good = loadTemplates().templates["quote_request"]!.request!.body as JsonObject;
    assert.deepEqual(await at("quote_request", good), { message: { ack: { status: "ACK" } } });
    const bad = structuredClone(good) as { context: JsonObject; message: JsonObject };
    delete bad.message["depositTerms"];
    bad.context["version"] = "0.1.3";
    const r = await at("quote_request", bad);
    assert.equal(((r["message"] as JsonObject)["ack"] as JsonObject)["status"], "NACK");
    const lines = String((r["error"] as JsonObject)["message"]).split("\n");
    assert.ok(lines.some((l) => l.startsWith("/message/depositTerms:")), lines.join(" | "));
    assert.ok(lines.some((l) => l.startsWith("/context/version:")), lines.join(" | "));
    assert.ok(lines.every((l) => /^\/[^\s:]*: /.test(l)), `each line starts with its path: ${lines.join(" | ")}`);
    assert.match(String(((await at("application_create", good))["error"] as JsonObject)["message"]), /\/context\/action: APPLICATION_CREATE_CONTEXT > CONTEXT_ACTION: is not one of the allowed values/);
    assert.match(String(((await at("quote_read", good))["error"] as JsonObject)["message"]), /GET read and has no body/);
    assert.match(String(((await at("search", good))["error"] as JsonObject)["message"]), /not an FD action/);
  });

  // The website's testing mode (`https://testing`): two sessions on the workbench's own api-service
  // endpoints, as the website's Scenario Testing makes them (its VITE_BASE_URL, another origin).
  const TESTING = "http://localhost:3032/api-service/ONDC:FIS14:FD/0.1.4";
  const testingSession = (npType: "BAP" | "BPP", subscriberUrl: string) => {
    const sid = `testing-${npType}-${randomUUID()}`;
    redis.data.set(sid, JSON.stringify({ transactionIds: [], flowMap: {}, npType, domain: "ONDC:FIS14:FD", version: "0.1.4", subscriberUrl, usecaseId: "FIXED DEPOSIT", flowConfigs: Object.fromEntries(runnable.map((f) => [f.id, f])) }));
    return sid;
  };

  it("testing mode refuses a session whose role does not match its endpoint", async () => {
    const r = await wbCall("POST", "/mock/flows/new", { session_id: testingSession("BPP", `${TESTING}/buyer`), flow_id: "fd_booking", transaction_id: randomUUID() });
    assert.match(JSON.stringify(r), /Testing mode: a BPP session's subscriber URL is the workbench's seller endpoint/);
  });

  // Both testing sessions list every flow (the counterparty's too, as for any domain): each plays in both.
  for (const f of flows) {
    for (const issuerFirst of [false, true]) {
      it(`testing mode: ${f.id}, ${issuerFirst ? "issuer" : "investor-app"} tab started first, complete in both sessions`, { timeout: 90_000 }, async () => {
        const bap = testingSession("BAP", `${TESTING}/buyer`);
        const bpp = testingSession("BPP", `${TESTING}/seller`);
        const tx = randomUUID();
        // Each tab starts the flow itself, as on the website (each with its own transaction id).
        const startBap = async () => {
          const r = await wbCall("POST", "/mock/flows/new", { session_id: bap, flow_id: f.id, transaction_id: randomUUID() });
          assert.equal(r["message"], "Mock Service is now listening for the next action", JSON.stringify(r));
        };
        const startBpp = async (waits: boolean) => {
          const r = await wbCall("POST", "/mock/flows/new", { session_id: bpp, flow_id: f.id, transaction_id: tx });
          assert.equal(r["success"], true, JSON.stringify(r));
          if (waits) assert.match(String(r["message"]), /waiting for the investor-app session to start/);
        };
        try {
          if (issuerFirst) {
            await startBpp(true);
            await sleep(300);
            // Nothing is sent until the investor-app tab runs the flow too.
            assert.equal(wb.evidence.since(0).filter((e) => e.transactionId === tx).length, 0);
            await startBap();
          } else {
            await startBap();
            await startBpp(false);
          }
          await settle(bpp, f.id, "DEPOSIT_ISSUER", tx, f);
          await settle(bap, f.id, "INVESTOR_APP", tx, f);
          // One transaction, seen from both sides.
          const flowTx = (sid: string) => (JSON.parse(redis.data.get(sid)!) as { flowMap: Record<string, string> }).flowMap[f.id];
          assert.equal(flowTx(bap), tx);
          assert.equal(flowTx(bpp), tx);
          // Each tab's report: the flow PASSes, nothing flagged.
          for (const sid of [bap, bpp]) {
            const rep = await reportOf(sid, f.id);
            assert.deepEqual(rep.flagged, [], `${f.id} (${sid}): the report flags`);
            assert.deepEqual(rep.flowResults, { [f.id]: "PASS" });
          }
        } finally {
          redis.data.delete(`${TESTING}/buyer`);
          redis.data.delete(`${TESTING}/seller`);
        }
      });
    }
  }

  it("testing mode keeps working after the website's base URL changes (sessions on the old origin stay remembered)", { timeout: 90_000 }, async () => {
    const f = flows.find((x) => x.id === "fd_booking")!;
    const OTHER = "http://workbench.internal/api-service/ONDC:FIS14:FD/0.1.4";
    for (const base of [TESTING, OTHER]) {
      const bap = testingSession("BAP", `${base}/buyer`);
      const bpp = testingSession("BPP", `${base}/seller`);
      const tx = randomUUID();
      try {
        const b = await wbCall("POST", "/mock/flows/new", { session_id: bpp, flow_id: f.id, transaction_id: tx });
        assert.match(String(b["message"]), /waiting for the investor-app session to start/, JSON.stringify(b));
        const a = await wbCall("POST", "/mock/flows/new", { session_id: bap, flow_id: f.id, transaction_id: randomUUID() });
        assert.equal(a["message"], "Mock Service is now listening for the next action", JSON.stringify(a));
        await settle(bpp, f.id, "DEPOSIT_ISSUER", tx, f);
        await settle(bap, f.id, "INVESTOR_APP", tx, f);
        const flowTx = (sid: string) => (JSON.parse(redis.data.get(sid)!) as { flowMap: Record<string, string> }).flowMap[f.id];
        assert.equal(flowTx(bap), tx, `${base}: the investor-app session has the transaction`);
        assert.equal(flowTx(bpp), tx, `${base}: the issuer session has the transaction`);
      } finally {
        redis.data.delete(`${base}/buyer`);
        redis.data.delete(`${base}/seller`);
      }
    }
  });

  it("the workbench's own state survives a restart: issuer, engine and replays come back from Redis, and flows carry on", { timeout: 120_000 }, async () => {
    await runFlow("fd_booking", "INVESTOR_APP");
    const before = { issuer: wb.parts().issuer!.snapshot(), engine: wb.workbench!.snapshot() };
    const port = Number(new URL(wb.origin).port);
    await wb.close();
    assert.ok([...redis.data.keys()].some((k) => k.startsWith("FD_WORKBENCH_STATE::")), "the state is kept in Redis");
    wb = await startPlayground({ stateDir: wbDir, port, callbackDelayMs: 30, realisationDelayMs: 100, vkycWindowMs: 1500, workbench: { redisUrl: redis.url, directives, dbUrl: db.url, dbApiKey: "db-key" } });
    assert.deepEqual(wb.parts().issuer!.snapshot(), before.issuer);
    assert.deepEqual(wb.workbench!.snapshot(), before.engine);
    const ran = await runFlow("fd_stale_version", "DEPOSIT_ISSUER");
    assert.deepEqual(ran.messages.flatMap((m) => m.findings), []);
  });

  it("the report is saved as the report service saves it; untested REPORTABLE flows are listed; a flow not run is Invalid", { timeout: 90_000 }, async () => {
    const ran = await runFlow("fd_booking", "INVESTOR_APP");
    const r = await wbCall("POST", `/report?sessionId=${ran.sessionId}&user_id=u-1`, { fd_booking: [], fd_quote_expired: [], flow_summary: { REPORTABLE: { total: 2, completed: 1 } } });
    assert.deepEqual(r["flowResults"], { fd_booking: "PASS", fd_quote_expired: "FAIL" });
    const html = String(r["html"]);
    assert.match(html, /Error: Expected 'consent_grant' after 'start', but found 'undefined'\./);
    // The summary: the session's REPORTABLE flows not in the request (the report service's wording).
    assert.match(html, /fd_document_rejected, [a-z_, ]+ is\/are mandatory and should be tested\./);
    assert.doesNotMatch(html, /fd_booking[a-z_, ]* is\/are mandatory/);
    const saved = db.reports.get(`PW_${ran.sessionId}`)!;
    assert.equal(Buffer.from(String(saved["data"]).replace(/^data:text\/html;base64,/, ""), "base64").toString("utf8"), html);
    assert.deepEqual([saved["total_tests"], saved["passed_tests"]], [2, 1]);
    assert.deepEqual(db.analytics.get(ran.sessionId), { flowSummary: { REPORTABLE: { total: 2, completed: 1 } }, flowMap: { fd_booking: "PASS", fd_quote_expired: "FAIL" } });
    assert.ok(db.keys.has("db-key"), "automation-db is called with its API key");
    // A missing session is the report service's error.
    const missing = await request({ method: "POST", url: `${wb.origin}/control/workbench/report?sessionId=nope`, insecureTls: true, headers: { "content-type": "application/json", "x-fd-control-token": wb.controlToken }, body: "{}" });
    assert.equal(missing.status, 404);
  });

  // The Scenario page creates sessions with stop-after-first-NACK on: flows whose refusals are
  // expected still complete (an expected refusal is not a failed step).
  for (const [flowId, role] of [["fd_stale_version", "DEPOSIT_ISSUER"], ["fd_quote_expired", "INVESTOR_APP"], ["fd_booking", "INVESTOR_APP"]] as const) {
    it(`session settings as the Scenario page sets them: ${flowId} as ${role === "INVESTOR_APP" ? "investor app" : "issuer"} completes`, { timeout: 90_000 }, async () => {
      const ran = await runFlow(flowId, role, { stopAfterFirstNack: true, timeValidations: true, protocolValidations: true, useGateway: true, headerValidaton: true });
      assert.deepEqual(ran.messages.flatMap((m) => m.findings), []);
    });
  }

  const roles = (f: FlowConfig): TesterRole[] => [...(f.tags?.includes("INVESTOR-UNDER-TEST") ? (["INVESTOR_APP"] as const) : []), ...(f.tags?.includes("ISSUER-UNDER-TEST") ? (["DEPOSIT_ISSUER"] as const) : [])];
  for (const f of runnable) {
    for (const role of roles(f)) {
      it(`${f.id} as ${role === "INVESTOR_APP" ? "investor app" : "issuer"}`, { timeout: 90_000 }, async () => {
        const ran = await runFlow(f.id, role);
        // Every message of the flow conforms, both ways (the edges' schema and protocol checks).
        assert.deepEqual((testFlows.includes(f) ? ran.all : ran.messages).flatMap((m) => m.findings.map((x) => `${m.direction} ${m.action}: ${x}`)), []);
        // Every message of the flow passes FD's L1 rules: the generated rules agree with real FD traffic.
        const broken = (testFlows.includes(f) ? ran.all : ran.messages).filter((m) => Object.keys(m.req).length > 0).flatMap((m) => runTests(RULES[m.action] ?? [], m.req).map((x) => `${m.direction} ${m.action}: ${x.pointer} ${x.name}`));
        assert.deepEqual(broken, []);
        OUTCOMES[f.id]?.(ran.messages, role);
        if (!testFlows.includes(f)) checkGolden(`${f.id}.${role}`, ran);
        // The report: a correct participant's flow PASSes, nothing flagged (schema, rules, the flow's checks, the journey).
        if (!testFlows.includes(f)) {
          const rep = await reportOf(ran.sessionId, f.id);
          if (process.env["FD_PAYLOAD_DUMP"]) for (const p of db.payloads.values()) if (p["flowId"] === f.id) console.log("PAYLOAD " + JSON.stringify({ action: p["action"], req: p["jsonRequest"], res: (p["jsonResponse"] as JsonObject)["response"] }));
          assert.deepEqual(rep.flagged, [], `${f.id} as ${role}: the report flags`);
          assert.deepEqual(rep.flowResults, { [f.id]: "PASS" });
          // Every message of the flow is in the report, each with its checks.
          assert.equal(rep.messages, JSON.parse(redis.data.get(`${(JSON.parse(redis.data.get(ran.sessionId)!) as { flowMap: Record<string, string> }).flowMap[f.id]}::${registration.cards.find((c) => c.role === role)!.subscriber_url}`)!).apiList.length);
          assert.ok(rep.passed >= rep.messages, `${f.id}: ${rep.passed} checks passed for ${rep.messages} messages`);
          if (process.env["FD_REPORT_DUMP"]) console.log(rep.html);
          if (process.env["FD_JUDGED_DUMP"]) { const st = JSON.parse(redis.data.get(ran.sessionId)!) as { flowMap: Record<string, string> }; const t = JSON.parse(redis.data.get(`${st.flowMap[f.id]}::${registration.cards.find((c) => c.role === role)!.subscriber_url}`)!) as { apiList: { action: string; judged?: unknown; response: unknown }[] }; for (const e of t.apiList) console.log("JUDGED", e.action, JSON.stringify(e.judged ?? null), JSON.stringify(e.response).slice(0, 120)); }
          if (process.env["FD_PAYLOAD_DUMP"]) for (const p of db.payloads.values()) if (p["flowId"] === f.id) console.log("PAYLOAD " + JSON.stringify({ action: p["action"], req: p["jsonRequest"], res: (p["jsonResponse"] as JsonObject)["response"] }));
        }
      });
    }
  }
});
