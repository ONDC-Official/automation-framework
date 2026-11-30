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
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import type { ApiData, FlowMap, TransactionCache } from "../src/workbench/mapper.ts";
import { buildFlowMap, buildPendingStep, checkAnswer, nextStep, reduceApiDataList } from "../src/workbench/mapper.ts";
import type { FlowConfig } from "../src/workbench/steps.ts";
import { VARIANTS } from "../src/workbench/steps.ts";

const routes = loadRouteTable().routes;
const flows = (JSON.parse(readFileSync(new URL("./fixtures/fd-flows.json", import.meta.url), "utf8")) as { flows: FlowConfig[] }).flows;
const booking = flows.find((f) => f.id === "fd_booking")!;
const api = (action: string, messageId: string, response: unknown, timestamp: string): ApiData => ({ entryType: "API", action, payloadId: `${action}-${messageId}`, messageId, response, timestamp });
const txOf = (subscriberType: "BAP" | "BPP", apiList: ApiData[]): TransactionCache => ({ flowId: "fd_booking", latestAction: "", latestTimestamp: "", subscriberType, messageIds: [], apiList });
const ACK = { message: { ack: { status: "ACK" } } };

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

describe("the FD build's flows", () => {
  it("13 flows; every step is an FD action owned by its sender, and every variant names a step of its flow", () => {
    assert.equal(flows.length, 13);
    const byAction = new Map(routes.map((r) => [r.action, r]));
    for (const f of flows) {
      for (const s of f.sequence) {
        const r = byAction.get(s.type);
        assert.ok(r, `${f.id}: ${s.type} is not an FD action`);
        assert.equal(s.owner, r.sender === "DEPOSIT_ISSUER" ? "BPP" : "BAP", `${f.id}: ${s.key}`);
      }
    }
    for (const [flowId, steps] of Object.entries(VARIANTS)) {
      const f = flows.find((x) => x.id === flowId);
      assert.ok(f, flowId);
      for (const key of Object.keys(steps)) assert.ok(f.sequence.some((s) => s.key === key), `${flowId}: ${key}`);
    }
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

let redis: Awaited<ReturnType<typeof fakeRedis>>;
let wb: Playground;
let np: Playground;
let registration: Registration;
let tester: Tester;

const wbCall = async (method: string, path: string, body?: unknown) => {
  const r = await request({ method, url: `${wb.origin}/control/workbench${path}`, insecureTls: true, timeoutMs: 30_000, headers: { "content-type": "application/json", "x-fd-control-token": wb.controlToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return JSON.parse(r.body || "{}") as JsonObject;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let sessions = 0;

/** What the website does: a session for the participant's role, with the flows from the config service. */
function openSession(role: TesterRole): string {
  const card = registration.cards.find((c) => c.role === role)!;
  const sessionId = `session-${++sessions}`;
  const session = { transactionIds: [], flowMap: {}, npType: role === "INVESTOR_APP" ? "BAP" : "BPP", domain: "ONDC:FIS14:FD", version: "0.1.4", subscriberId: card.subscriber_id, subscriberUrl: card.subscriber_url, usecaseId: "FIXED DEPOSIT", flowConfigs: Object.fromEntries(flows.map((f) => [f.id, f])) };
  redis.data.set(sessionId, JSON.stringify(session));
  return sessionId;
}

/** Runs `flowId` with the participant as `role`, as a tester does on the website, until it is complete. */
interface Ran {
  map: FlowMap;
  /** Every message of the flow, as the workbench saw it, in order. */
  messages: Seen[];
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

async function runFlow(flowId: string, role: TesterRole): Promise<Ran> {
  const since = wb.evidence.since(0).at(-1)?.seq ?? 0;
  const sessionId = openSession(role);
  const flow = flows.find((f) => f.id === flowId)!;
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
    const messages = all
      .filter((e) => e.action && (e.transactionId === flowTx || (e.method === "GET" && [...apps].some((id) => e.url.includes(`/${id}`)))))
      .map((e) => ({ direction: e.direction, action: e.action!, status: e.status, ...(e.messageId ? { messageId: e.messageId } : {}), req: parseJson(e.requestBody), res: parseJson(e.responseBody), raw: e.requestBody, answer: e.responseBody, findings: e.findings.filter((f) => f.severity === "error").map((f) => `${f.code}: ${f.message}`) }));
    return { map, messages };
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
  return map;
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
};

describe("end to end: each flow in each role it tests", { concurrency: false }, () => {
  before(async () => {
    redis = await fakeRedis();
    wb = await startPlayground({ stateDir: mkdtempSync(join(tmpdir(), "fd-wb-e2e-")), port: 0, callbackDelayMs: 30, realisationDelayMs: 100, vkycWindowMs: 1500, workbench: { redisUrl: redis.url } });
    ({ np, registration } = await startSampleParticipant({ workbench: wb.origin, stateDir: mkdtempSync(join(tmpdir(), "fd-np-e2e-")), port: 0, callbackDelayMs: 30, realisationDelayMs: 100, vkycWindowMs: 1500, workbenchToken: wb.controlToken }));
    tester = new Tester({ parts: np.parts(), routes, flows, workbenchIssuer: registration.workbenchIssuer });
  });
  after(async () => {
    await np?.close();
    await wb?.close();
    redis?.server.close();
  });

  const roles = (f: FlowConfig): TesterRole[] => [...(f.tags?.includes("INVESTOR-UNDER-TEST") ? (["INVESTOR_APP"] as const) : []), ...(f.tags?.includes("ISSUER-UNDER-TEST") ? (["DEPOSIT_ISSUER"] as const) : [])];
  for (const f of flows) {
    for (const role of roles(f)) {
      it(`${f.id} as ${role === "INVESTOR_APP" ? "investor app" : "issuer"}`, { timeout: 90_000 }, async () => {
        const ran = await runFlow(f.id, role);
        // Every message of the flow conforms, both ways (the edges' schema and protocol checks).
        assert.deepEqual(ran.messages.flatMap((m) => m.findings.map((x) => `${m.direction} ${m.action}: ${x}`)), []);
        OUTCOMES[f.id]?.(ran.messages, role);
      });
    }
  }
});
