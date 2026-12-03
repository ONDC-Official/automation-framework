/**
 * The website session's validation settings for FD (workbench/settings.ts), each on and off, with
 * Beckn's defaults, FD's two adaptations (time: requests only; stop: an expected refusal is not a
 * failure), and FD's real L1 rules.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Identity, JsonObject } from "@ondc-fd/fd-transport";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { loadTemplates } from "@ondc-fd/fd-templates";
import type { Recorder } from "../../src/fd-api-service/recorder.ts";
import type { ApiData, TransactionCache } from "../../src/fd-mock-service/types/cache-types.ts";
import type { SessionSettings } from "../../src/fd-api-service/session-validations.ts";
import { DEFAULT_SETTINGS, sessionPolicy, settingsOf } from "../../src/fd-api-service/session-validations.ts";
import { ruleSource } from "../../src/fd-api-service/validate-payload.ts";

const routes = loadRouteTable().routes;
const route = (a: string) => routes.find((r) => r.action === a)!;
const receiver = { role: "DEPOSIT_ISSUER" } as Identity;
const ACK = { message: { ack: { status: "ACK" } } };
const NACK = { message: { ack: { status: "NACK" } }, error: { code: "FD-PROTOCOL-0011" } };
const api = (response: unknown, judged?: ApiData["judged"]): ApiData => ({ entryType: "API", action: "x", payloadId: "p", messageId: String(Math.random()), response, timestamp: "2026-11-30T10:00:00.000+05:30", ...(judged ? { judged } : {}) });

/** A policy over a fake recorder: one session with `settings` and a transaction. */
function policy(settings: Partial<SessionSettings> | null, transaction: Partial<TransactionCache> | null = null) {
  const recorder = { messageSession: async () => (settings === null ? undefined : { sessionId: "s", settings: settingsOf(settings), transaction: transaction ? ({ apiList: [], latestTimestamp: "", ...transaction } as TransactionCache) : null }) } as unknown as Recorder;
  return sessionPolicy(() => recorder, ruleSource(undefined, "ONDC:FIS14:FD", "0.1.4"));
}
const body = (action: string, change: (b: JsonObject) => void = () => {}) => {
  const b = structuredClone(loadTemplates().templates[action]!.request!.body) as JsonObject;
  change(b);
  return b;
};
const check = (p: ReturnType<typeof policy>, action: string, b: JsonObject) => p.check!({ receiver, route: route(action), body: b, context: b["context"] as JsonObject, signerId: "np" });

describe("session validation settings (as the Beckn workbench applies them)", () => {
  it("defaults are Beckn's: header, protocol and time checks on, stop-after-first-NACK off", () => {
    assert.deepEqual(DEFAULT_SETTINGS, { headerValidaton: true, protocolValidations: true, timeValidations: true, stopAfterFirstNack: false });
    assert.deepEqual(settingsOf({ headerValidaton: false, useGateway: true }), { ...DEFAULT_SETTINGS, headerValidaton: false });
  });

  it("header validation: the signature is checked unless the session turns it off; outside a session, always", async () => {
    assert.equal(await policy({}).checkSignature!({ receiver, claimed: "np", context: undefined }), true);
    assert.equal(await policy({ headerValidaton: false }).checkSignature!({ receiver, claimed: "np", context: undefined }), false);
    assert.equal(await policy(null).checkSignature!({ receiver, claimed: "np", context: undefined }), true);
  });

  it("protocol validations: a broken L1 rule is a NACK naming the rule and its field; off, it passes", async () => {
    const broken = body("quote_request", (b) => delete (b["message"] as JsonObject)["schemeId"]);
    const r = await check(policy({}), "quote_request", broken);
    assert.equal(r?.transport, "SCHEMA_VIOLATION");
    assert.equal(r?.fieldPath, "/message/schemeId");
    assert.match(r!.message, /SCHEME_ID/);
    assert.equal(await check(policy({ protocolValidations: false }), "quote_request", broken), undefined);
    assert.equal(await check(policy({}), "quote_request", body("quote_request")), undefined, "a correct message passes");
  });

  it("time validations: a request older than the flow's latest message is a NACK; off, or a callback, it passes", async () => {
    const tx = { latestTimestamp: "2099-01-01T00:00:00.000+05:30" };
    const r = await check(policy({}, tx), "quote_request", body("quote_request"));
    assert.equal(r?.transport, "MESSAGE_EXPIRED");
    assert.equal(r?.fieldPath, "/context/timestamp");
    assert.match(r!.message, /stale context timestamp/);
    assert.equal(await check(policy({ timeValidations: false }, tx), "quote_request", body("quote_request")), undefined);
    // FD: the issuer's callbacks may arrive out of order (scenario 38).
    assert.equal(await check(policy({}, tx), "on_application_create", body("on_application_create")), undefined);
  });

  it("stop after first NACK: on, a flow with a failed step refuses the next message; an expected refusal is not a failure", async () => {
    const failed = { apiList: [api(ACK), api(NACK)] };
    assert.equal((await check(policy({ stopAfterFirstNack: true }, failed), "quote_request", body("quote_request")))?.transport, "FLOW_STOPPED_AFTER_NACK");
    assert.equal(await check(policy({ stopAfterFirstNack: false }, failed), "quote_request", body("quote_request")), undefined);
    const expected = { apiList: [api(ACK), api(NACK, { subStatus: "SUCCESS", findings: [] })] };
    assert.equal(await check(policy({ stopAfterFirstNack: true }, expected), "quote_request", body("quote_request")), undefined);
    const judgedError = { apiList: [api(ACK, { subStatus: "ERROR", findings: ["x"] })] };
    assert.equal((await check(policy({ stopAfterFirstNack: true }, judgedError), "quote_request", body("quote_request")))?.transport, "FLOW_STOPPED_AFTER_NACK");
  });

  it("outside a website session, the policy adds nothing", async () => {
    const broken = body("quote_request", (b) => delete (b["message"] as JsonObject)["schemeId"]);
    assert.equal(await check(policy(null), "quote_request", broken), undefined);
  });
});
