/**
 * FD on the Beckn workbench: the flows in the Beckn `Flow` format, and the flow state computed
 * with the mock service's rules (automation-mock-playground-service mapper and pending-step
 * truth table), from a transaction's apiList.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { fdFlows } from "../src/workbench/flows.ts";
import type { ApiData, TransactionCache } from "../src/workbench/mapper.ts";
import { buildFlowMap, buildPendingStep, checkAnswer, nextStep, reduceApiDataList } from "../src/workbench/mapper.ts";

const routes = loadRouteTable().routes;
const flows = fdFlows(routes);
const booking = flows.find((f) => f.id === "fd_booking")!;
const api = (action: string, messageId: string, response: unknown, timestamp: string): ApiData => ({ entryType: "API", action, payloadId: `${action}-${messageId}`, messageId, response, timestamp });
const tx = (subscriberType: "BAP" | "BPP", apiList: ApiData[]): TransactionCache => ({ flowId: "fd_booking", latestAction: "", latestTimestamp: "", subscriberType, messageIds: [], apiList });
const ACK = { message: { ack: { status: "ACK" } } };

describe("FD flows in the Beckn Flow format", () => {
  it("every step is a route-table action, owned by its sender, with each ASYNC request's callback after it", () => {
    const byAction = new Map(routes.map((r) => [r.action, r]));
    for (const f of flows) {
      assert.deepEqual(f.extraSequence, []);
      f.sequence.forEach((s, i) => {
        const r = byAction.get(s.type);
        assert.ok(r, `${f.id}: ${s.type}`);
        assert.equal(s.owner, r.sender === "DEPOSIT_ISSUER" ? "BPP" : "BAP", `${f.id}: ${s.key}`);
        if (r.callback) assert.equal(f.sequence[i + 1]?.type, r.callback, `${f.id}: ${s.key} is followed by ${r.callback}`);
      });
      assert.equal(new Set(f.sequence.map((s) => s.key)).size, f.sequence.length, `${f.id}: step keys are unique`);
      assert.equal(f.sequence[0]!.expect, true, `${f.id}: the first step expects the participant`);
      assert.ok(f.sequence.slice(1).every((s) => s.expect === undefined));
    }
  });
});

describe("the flow state, by the mock service's rules", () => {
  it("pending steps: WAITING beyond the cursor; LISTENING when the participant owns the next step; RESPONDING when the workbench does", () => {
    const step = booking.sequence[0]!; // quote_request, owner BAP
    assert.equal(buildPendingStep(step, 0, false, "BAP", "AVAILABLE")[0]!.status, "WAITING");
    assert.equal(buildPendingStep(step, 0, true, "BAP", "AVAILABLE")[0]!.status, "LISTENING");
    assert.equal(buildPendingStep(step, 0, true, "BAP", "WORKING")[0]!.status, "LISTENING");
    assert.equal(buildPendingStep(step, 0, true, "BPP", "AVAILABLE")[0]!.status, "RESPONDING");
    const unsolicited = { ...step, unsolicited: true };
    assert.deepEqual(buildPendingStep(unsolicited, 0, true, "BPP", "AVAILABLE").map((s) => [s.status, s.input]), [["INPUT-REQUIRED", []]]);
    assert.deepEqual(buildPendingStep(unsolicited, 0, true, "BPP", "WORKING").map((s) => s.status), ["RESPONDING"]);
  });

  it("history: in-order actions complete the sequence; an out-of-order or unknown one is a missed step", () => {
    const t = tx("BAP", [
      api("quote_request", "m1", { message: { quote: {} } }, "2026-11-28T10:00:00.000Z"),
      api("application_create", "m3", ACK, "2026-11-28T10:00:02.000Z"),
      api("quote_read", "m2", { message: { quote: {} } }, "2026-11-28T10:00:01.000Z"),
      api("deposit_read", "m4", { message: {} }, "2026-11-28T10:00:03.000Z"),
    ]);
    const map = buildFlowMap(t, booking, "AVAILABLE");
    assert.deepEqual(map.sequence.filter((s) => s.status === "COMPLETE").map((s) => s.actionId), ["quote_request", "quote_read"]);
    const [outOfOrder, unknown] = map.missedSteps;
    assert.match(outOfOrder!.description!, /^action executed out of order - expected at step \d+, but step 2 not completed$/);
    assert.equal(unknown!.description, "action not found in flow sequence");
    assert.equal(nextStep(map)!.actionId, "consent_grant_eligibility");
    assert.equal(nextStep(map)!.status, "LISTENING");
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
