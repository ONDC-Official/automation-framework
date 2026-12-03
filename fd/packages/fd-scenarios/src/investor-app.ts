/**
 * The investor-app conformance pack: the workbench plays the issuer and sends a webhook (one
 * the app declares it receives; on_lifecycle_event by default) to the investor app under test, then checks what the app answers. A conforming app receipts a good
 * message and refuses, with a NACK, one whose signature, signer, schema, ttl, action or
 * message_id is wrong.
 *
 * What is required and what is only reported. The spec's Ack says a callee's refusal of an
 * asynchronous action (a webhook is one) is HTTP 200, a NACK whose `error` is an FD Error of
 * class PROTOCOL or PARTICIPANT, with the received `context` echoed. That much every refusal
 * check requires. The spec allocates no code for a bad signature, an unknown signer, an
 * expired ttl or a reused message_id; the workbench's own codes for these (FD-PROTOCOL-91xx,
 * FD-PARTICIPANT-9101) are supplements, so an app is not required to use them: the code it
 * chose is reported, with whether the catalogue knows it. (HTTP 401 is the gateway's refusal
 * of a failed authentication, GatewayNack; with no gateway in the path the callee answers 200.)
 */
import { randomUUID } from "node:crypto";
import type { Evidence, Exchange, FdTransport, JsonObject } from "@ondc-fd/fd-transport";
import { request } from "@ondc-fd/fd-transport";
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import type { Simulator } from "@ondc-fd/fd-issuer-model";
import { authorizationHeader, generateKeyPair, istTimestamp } from "@ondc-fd/fd-signing";
import type { Endpoint, StepResult } from "./kit.ts";
import { faults } from "./faults.ts";

export interface InvestorAppTarget {
  /** The workbench's edge; the pack sends as its DEPOSIT_ISSUER. */
  edge: FdTransport;
  evidence: Evidence;
  simulator: Simulator;
  codes: ErrorCodes;
  /** The investor app under test: its subscriber_id and the base URI of its FD endpoints. */
  app: Endpoint;
  /** Accept a self-signed certificate on the app (local runs only). */
  insecureTls?: boolean;
  /** The webhook to send: one the app declared it receives. Default on_lifecycle_event. */
  webhook?: string;
}

export interface InvestorAppCheck {
  id: string;
  name: string;
  outcome: "pass" | "fail";
  steps: StepResult[];
}

/** The webhooks the pack can send, in order of preference: each from the spec's own example. */
export const PACK_WEBHOOKS = ["on_lifecycle_event", "on_deposit_booked", "on_payment_status", "on_application_state_change", "on_kyc_status", "on_action_required", "on_refund_status", "on_grievance_status", "on_sla_escalation"];

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): JsonObject => (isObj(v) ? v : {});
const parse = (text: string): JsonObject => {
  try {
    return obj(JSON.parse(text));
  } catch {
    return {};
  }
};
const ackOf = (e: Exchange) => String(obj(obj(parse(e.responseBody)["message"])["ack"])["status"] ?? "");
const errorOf = (e: Exchange) => obj(parse(e.responseBody)["error"]);

class CheckFailure extends Error {}
const expect = (cond: unknown, msg: string) => {
  if (!cond) throw new CheckFailure(msg);
};

export async function runInvestorAppChecks(t: InvestorAppTarget): Promise<InvestorAppCheck[]> {
  const WEBHOOK = t.webhook ?? "on_lifecycle_event";
  if (!PACK_WEBHOOKS.includes(WEBHOOK)) throw new Error(`the pack cannot send ${WEBHOOK}; it sends one of ${PACK_WEBHOOKS.join(", ")}`);
  const other = WEBHOOK === "on_deposit_booked" ? "on_payment_status" : "on_deposit_booked";
  const send = (opts: { fault?: Parameters<FdTransport["send"]>[1]["fault"]; edit?: Parameters<FdTransport["send"]>[1]["edit"] } = {}) => {
    const body = t.simulator.compose(WEBHOOK);
    return t.edge.send("DEPOSIT_ISSUER", { action: WEBHOOK, toUri: t.app.uri, toSubscriberId: t.app.subscriberId, body, ...(opts.fault ? { fault: opts.fault } : {}), ...(opts.edit ? { edit: opts.edit } : {}) });
  };
  const describeCode = (e: Exchange) => {
    const code = String(errorOf(e)["code"] ?? "(no code)");
    const known = t.codes.get(code);
    return known ? `${code} (${known.class}${known.reason ? `, ${known.reason}` : ""})` : `${code} (not catalogued)`;
  };
  /** Refused as the spec's Ack requires of a callee: HTTP 200, NACK, a PROTOCOL or PARTICIPANT Error, the context echoed. */
  const refused = (e: Exchange, what: string): string => {
    expect(e.status !== null, `${what}: not delivered (${e.error ?? "no answer"})`);
    expect(ackOf(e) !== "ACK", `${what} was accepted (ACK): a conforming app must refuse it`);
    expect(ackOf(e) === "NACK", `${what}: the answer is not a NACK: HTTP ${e.status} ${e.responseBody.slice(0, 160)}`);
    expect(e.status === 200, `${what}: a callee's NACK is HTTP 200; got ${e.status}`);
    const err = errorOf(e);
    expect(typeof err["code"] === "string", `${what}: the NACK carries no error code`);
    expect(err["class"] === "PROTOCOL" || err["class"] === "PARTICIPANT", `${what}: a refusal of an asynchronous message is of class PROTOCOL or PARTICIPANT; got ${String(err["class"])}`);
    expect(isObj(parse(e.responseBody)["context"]), `${what}: the NACK does not echo the received context`);
    return `NACK, HTTP ${e.status}, ${describeCode(e)}`;
  };

  const checks: { id: string; name: string; run: (step: (name: string, fn: () => Promise<string>) => Promise<void>) => Promise<void> }[] = [
    {
      id: "IA-1",
      name: "a correctly signed, schema-valid webhook is receipted",
      run: async (step) =>
        step(`${WEBHOOK} from a registered issuer → HTTP 200 ACK`, async () => {
          const e = await send();
          expect(e.status !== null, `not delivered: ${e.error ?? "no answer"}`);
          const transport = (e.findings ?? []).filter((f) => f.severity === "error");
          expect(e.status === 200 && ackOf(e) === "ACK", `HTTP ${e.status} ${ackOf(e) || e.responseBody.slice(0, 160)}${ackOf(e) === "NACK" ? `: ${describeCode(e)}` : ""}`);
          expect(transport.length === 0, `the receipt does not conform: ${transport.map((f) => f.message).join("; ")}`);
          return "ACK";
        }),
    },
    {
      id: "IA-2",
      name: "a body changed after signing is refused",
      run: async (step) =>
        step("the signature no longer covers the body → NACK", async () => refused(await send({ fault: { label: "context.ttl changed after signing", afterSigning: (raw: string) => raw.replace(/"ttl":"PT(\d+)S"/, (_m, n: string) => `"ttl":"PT${Number(n) + 1}S"`) } }), "a tampered body")),
    },
    {
      id: "IA-3",
      name: "a signer the Registry does not know is refused",
      run: async (step) =>
        step("signed by an unregistered subscriber → NACK", async () => {
          const first = await send();
          expect(first.status !== null, `not delivered: ${first.error ?? "no answer"}`);
          const b = parse(first.requestBody);
          Object.assign(obj(b["context"]), { message_id: randomUUID(), timestamp: istTimestamp() });
          const raw = JSON.stringify(b);
          const keys = generateKeyPair();
          const res = await request({
            method: "POST",
            url: first.url,
            body: raw,
            headers: { "content-type": "application/json", authorization: authorizationHeader({ body: raw, privateKey: keys.privateKey, subscriberId: `unregistered-${randomUUID().slice(0, 8)}.fd.local`, uniqueKeyId: "u1" }) },
            insecureTls: t.insecureTls ?? false,
          });
          const e = { ...first, status: res.status, responseBody: res.body } as Exchange;
          return refused(e, "an unknown signer");
        }),
    },
    {
      id: "IA-4",
      name: "a schema-invalid webhook is refused",
      run: async (step) =>
        step("the message left out of the body → NACK", async () =>
          refused(await send({ fault: faults.edit("message left out", (b) => void delete b["message"]) }), "a body without its message")),
    },
    {
      id: "IA-5",
      name: "a message past timestamp + ttl is refused",
      run: async (step) => step("sent an hour after its timestamp, ttl PT30S → NACK", async () => refused(await send({ fault: faults.expiredTtl() }), "an expired message")),
    },
    {
      id: "IA-6",
      name: "context.action must be the path's action",
      run: async (step) => step(`context.action ${other} on /${WEBHOOK} → NACK`, async () => refused(await send({ fault: faults.actionNot(other) }), "a mismatched action")),
    },
    {
      id: "IA-7",
      name: "a redelivered message gets the same answer; a reused message_id with another body is refused",
      run: async (step) => {
        const messageId = randomUUID();
        const pin = (b: JsonObject) => void (obj(b["context"])["message_id"] = messageId);
        let first: Exchange | undefined;
        await step("first delivery → ACK", async () => {
          first = await send({ edit: { label: `message_id pinned to ${messageId}`, apply: pin } });
          expect(first.status === 200 && ackOf(first) === "ACK", `HTTP ${first.status} ${ackOf(first)}${ackOf(first) === "NACK" ? `: ${describeCode(first)}` : ""}`);
          return "ACK";
        });
        await step("the same signed bytes again (a redelivery) → the same answer", async () => {
          const res = await request({ method: "POST", url: first!.url, body: first!.requestBody, headers: { "content-type": "application/json", authorization: first!.authorization! }, insecureTls: t.insecureTls ?? false });
          const again = { ...first!, status: res.status, responseBody: res.body } as Exchange;
          expect(res.status === 200 && ackOf(again) === "ACK", `HTTP ${res.status} ${ackOf(again)}${ackOf(again) === "NACK" ? `: ${describeCode(again)}` : ""}; the first answer was ACK`);
          return "ACK";
        });
        await step("the same message_id with a different body → NACK", async () =>
          refused(
            await send({
              fault: faults.edit(`message_id ${messageId} reused, another body`, (b) => {
                pin(b);
                obj(b["context"])["ttl"] = "PT29S";
              }),
            }),
            "a reused message_id",
          ),
        );
      },
    },
  ];

  const results: InvestorAppCheck[] = [];
  for (const c of checks) {
    const steps: StepResult[] = [];
    const step = async (name: string, fn: () => Promise<string>) => {
      try {
        steps.push({ name, ok: true, detail: await fn() });
      } catch (e) {
        steps.push({ name, ok: false, detail: (e as Error).message });
        throw e;
      }
    };
    try {
      await c.run(step);
      results.push({ id: c.id, name: c.name, outcome: "pass", steps });
    } catch {
      results.push({ id: c.id, name: c.name, outcome: "fail", steps });
    }
  }
  return results;
}

/**
 * The webhook sweep: each webhook in `webhooks` sent once, from its spec example, to the investor
 * app. An ACK says only that context, signature and shape are good (the spec's Ack: validation is
 * decoupled from processing), so a conforming app receipts each one whether or not it knows the
 * object it names.
 */
export async function runWebhookSweep(t: InvestorAppTarget, webhooks: string[]): Promise<StepResult[]> {
  const steps: StepResult[] = [];
  for (const action of webhooks) {
    const e = await t.edge.send("DEPOSIT_ISSUER", { action, toUri: t.app.uri, toSubscriberId: t.app.subscriberId, body: t.simulator.compose(action) });
    const ack = ackOf(e);
    const ok = e.status === 200 && ack === "ACK";
    steps.push({ name: `${action} → receipted`, ok, detail: ok ? "ACK" : e.status === null ? `not delivered: ${e.error ?? "no answer"}` : `HTTP ${e.status} ${ack || e.responseBody.slice(0, 120)}${ack === "NACK" ? ` ${String(errorOf(e)["code"] ?? "")}` : ""}` });
  }
  return steps;
}
