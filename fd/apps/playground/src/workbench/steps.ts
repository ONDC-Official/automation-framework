/**
 * The steps of FD's flows (the FD build's flows, served by the config service like any domain's),
 * as either side sends them. Used by the FD workbench (the mock's part: it plays the counterparty
 * of the participant under test) and by the test participant (it plays the participant).
 *
 *   investor-app steps   every BAP-owned step: the request built from the spec's templates,
 *                        carrying the flow's transaction_id and what the flow learnt so far.
 *   issuer steps         the issuer-initiated webhooks a flow names (on_kyc_status,
 *                        on_action_required, …): sent by the issuer model's `push()` when the flow
 *                        reaches them (P-14). Callbacks are answered by the issuer itself.
 *
 * A step's variant comes from its flow, as the FD build describes it (`VARIANTS`); a step that
 * is not listed is the action as the journey sends it.
 */
import { randomUUID } from "node:crypto";
import type { Exchange, JsonObject } from "@ondc-fd/fd-edge";
import type { RunTarget } from "@ondc-fd/fd-scenarios";
import { Kit } from "@ondc-fd/fd-scenarios";
import type { IssuerModel } from "@ondc-fd/fd-simulator";
import { istTimestamp } from "@ondc-fd/fd-wire";

/** One step of a flow, as the config service serves it. */
export interface FlowStep {
  key: string;
  type: string;
  owner: "BAP" | "BPP";
  unsolicited: boolean;
  pair: string | null;
  description?: string;
  expect?: boolean;
  label?: string;
  repeat?: number;
}
export interface FlowConfig {
  id: string;
  description: string;
  sequence: FlowStep[];
  extraSequence?: FlowStep[];
  tags?: string[];
}

type Variant = "staleVersion" | "previousQuote" | "requote" | "otherPan" | "replay" | "correction";

/** Steps whose content the flow's description fixes (the FD build's flow descriptions). */
export const VARIANTS: Record<string, Record<string, Variant>> = {
  // Scenario 34: confirm against a stale version, then (after a re-read) on the current one.
  fd_stale_version: { application_confirm_1: "staleVersion" },
  // Scenario 36: re-quote within the application; a confirm echoing the replaced quote's digest.
  fd_replaced_quote_digest: { quote_request_2: "requote", application_confirm_1: "previousQuote" },
  // Scenario 37: a second party_submit with a different PAN.
  fd_party_conflict: { party_submit_2: "otherPan" },
  // Scenario 35: nominee_register again, the same message_id and bytes.
  fd_replayed_request: { nominee_register_2: "replay" },
  // Scenario 8: the correction the issuer's RESUBMIT_DOCUMENT asks for.
  fd_document_rejected: { party_submit_2: "correction" },
  // Scenario 6: re-quote with previousQuoteId after the quote expired; the application is kept.
  fd_quote_expired: { quote_request_2: "requote" },
};

/** How the workbench's issuer runs a flow's transaction (P-14). */
export const ISSUER_SCRIPTS: Record<string, { holdKycCallbackMs?: number }> = {
  // Scenario 38: on_kyc_status (newer) overtakes on_kyc_initiate (older snapshot).
  fd_out_of_order: { holdKycCallbackMs: 3000 },
};

/** Scenario set-up the issuer does before the participant's step (scenario 6: the quote expires). */
export const BEFORE_PARTICIPANT_STEP: Record<string, Record<string, "expireQuote">> = {
  fd_quote_expired: { application_confirm_1: "expireQuote" },
};

/** Scenario 12: on_deposit_booked delivered this many times, concurrently, same message_id and bytes. */
export const REDELIVERIES: Record<string, Record<string, number>> = {
  fd_redelivered_booking: { on_deposit_booked_1: 5 },
};

/** What the investor-app side has learnt in a flow's transaction. */
export interface Carry {
  quote?: JsonObject;
  /** The quote a re-quote replaced. */
  previousQuote?: JsonObject;
  applicationId?: string;
  version: number;
  consents: Record<string, string>;
  depositId?: string;
}
export const newCarry = (): Carry => ({ version: 1, consents: {} });

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): JsonObject => (isObj(v) ? v : {});
const parse = (text: string): JsonObject => {
  try {
    return obj(JSON.parse(text));
  } catch {
    return {};
  }
};

/**
 * What an exchange teaches the investor-app side: the application's version (the highest seen,
 * so an older snapshot arriving late never wins, scenario 38) and the booked deposit.
 */
export function learn(c: Carry, e: Exchange, asInvestorApp: boolean): void {
  const inbound = asInvestorApp ? e.direction === "in" : e.direction === "out";
  const m = inbound ? obj(parse(e.requestBody)["message"]) : obj(parse(e.responseBody)["message"]);
  const app = obj(m["application"]);
  if (c.applicationId && app["applicationId"] !== undefined && app["applicationId"] !== c.applicationId) return;
  if (typeof app["version"] === "number" && app["version"] > c.version) c.version = app["version"];
  if (isObj(m["deposit"]) && typeof m["deposit"]["depositId"] === "string") c.depositId = m["deposit"]["depositId"];
}

/** The journey's builders, every message carrying the flow's transaction_id. */
export class FlowKit extends Kit {
  private readonly tx: string;
  constructor(t: RunTarget, tx: string) {
    super(t, t.evidence.since(0).at(-1)?.seq ?? 0);
    this.tx = tx;
  }
  override send(action: string, body: JsonObject, opts: Parameters<Kit["send"]>[2] = {}) {
    if (Object.keys(body).length > 0) body["context"] = { ...obj(body["context"]), transaction_id: this.tx };
    return super.send(action, body, opts);
  }
}

const PAN = "ZZZPZ9999Z";
const PURPOSES = ["ELIGIBILITY_CHECK", "KYC", "DEPOSIT_BOOKING"];

/** Sends the BAP-owned step `step` of `flowId` in transaction `tx`, as the investor app of `t`. */
export async function sendInvestorStep(t: RunTarget, c: Carry, flowId: string, step: FlowStep, tx: string): Promise<Exchange> {
  const k = new FlowKit(t, tx);
  const sim = t.simulator;
  const variant = VARIANTS[flowId]?.[step.key];
  const m = (body: JsonObject) => body["message"] as JsonObject;
  const needApp = () => {
    if (!c.applicationId || !c.quote) throw new Error(`${step.key}: no application in this flow yet`);
    return c.applicationId;
  };
  const guarded = (action: string, change: (msg: JsonObject) => void = () => {}, quote = c.quote!, version = c.version) => {
    const applicationId = needApp();
    const body = k.onApplication(action, applicationId, quote, version);
    change(m(body));
    return k.send(action, body, { params: { applicationId } });
  };

  switch (step.type) {
    case "consent_grant": {
      // The consents the journey needs, granted to the issuer under one application id, before the application exists.
      c.applicationId ??= `APP-WB-${randomUUID().slice(0, 8).toUpperCase()}`;
      const body = sim.compose("consent_grant");
      const templates = m(body)["consents"] as JsonObject[];
      const at = Date.now();
      m(body)["consents"] = PURPOSES.map((purpose) => {
        const consentId = `CNS-WB-${randomUUID().slice(0, 8).toUpperCase()}`;
        c.consents[purpose] = consentId;
        const tpl = structuredClone(templates.find((x) => x["purpose"] === purpose) ?? templates[0]!);
        return Object.assign(tpl, { consentId, applicationId: c.applicationId, purpose, grantedTo: t.issuer.subscriberId, dataFiduciary: t.issuer.subscriberId, capturedBy: t.edge.identity("INVESTOR_APP").subscriberId, capturedAt: istTimestamp(new Date(at - 60_000)), validFrom: istTimestamp(new Date(at - 60_000)), validUntil: istTimestamp(new Date(at + 3_600_000)) });
      });
      (body["fdEnvelope"] as JsonObject)["correlation"] = { applicationId: c.applicationId };
      return k.send("consent_grant", body);
    }
    case "quote_request": {
      if (variant === "requote") {
        const was = c.quote;
        if (!was) throw new Error(`${step.key}: no quote to replace`);
        const r = await k.quote((msg) => Object.assign(msg, { previousQuoteId: was["quoteId"], ...(c.applicationId ? { applicationId: c.applicationId } : {}) }));
        c.previousQuote = was;
        c.quote = r.quote;
        return r.exchange;
      }
      const r = await k.quote();
      // The flow's quote is its first; later plain quotes are answer-time samples (scenario 103).
      c.quote ??= r.quote;
      return r.exchange;
    }
    case "quote_read":
      return k.send("quote_read", {}, { params: { quoteId: String(c.quote?.["quoteId"]) } });
    case "application_create": {
      if (!c.quote) throw new Error(`${step.key}: no quote yet`);
      const applicationId = (c.applicationId ??= `APP-WB-${randomUUID().slice(0, 8).toUpperCase()}`);
      const body = sim.compose("application_create", { applicationId, quoteId: String(c.quote["quoteId"]) });
      const app = obj(m(body)["application"]);
      app["depositTerms"] = { ...obj(app["depositTerms"]), principal: structuredClone(c.quote["requestedAmount"]!), tenure: structuredClone(c.quote["tenure"]!), payoutFrequency: c.quote["payoutFrequency"]! };
      c.version = 1;
      return k.send("application_create", body);
    }
    case "application_read":
      return k.send("application_read", {}, { params: { applicationId: needApp() } });
    case "eligibility_check":
      return guarded("eligibility_check", (msg) => Object.assign(msg, { consentId: c.consents["ELIGIBILITY_CHECK"], identifiers: [{ type: "PAN", value: PAN }] }));
    case "party_submit":
      return guarded("party_submit", (msg) => {
        if (variant === "otherPan") (obj((msg["parties"] as JsonObject[])[0])["identifiers"] as JsonObject[])[0]!["value"] = PAN;
        if (variant === "correction") msg["isCorrection"] = true;
      });
    case "application_confirm":
      if (variant === "staleVersion") return guarded("application_confirm", () => {}, c.quote!, Math.max(1, c.version - 1));
      if (variant === "previousQuote") {
        if (!c.previousQuote) throw new Error(`${step.key}: no replaced quote`);
        return guarded("application_confirm", () => {}, c.previousQuote);
      }
      return guarded("application_confirm");
    case "nominee_register": {
      if (variant === "replay") {
        const first = t.evidence.since(0).filter((x) => x.direction === "out" && x.action === "nominee_register" && x.transactionId === tx).at(-1);
        if (!first) throw new Error(`${step.key}: no nominee_register to replay`);
        const original = parse(first.requestBody);
        return k.send("nominee_register", structuredClone(original), { params: { applicationId: needApp() }, edit: { label: "replay: the same message_id and bytes", apply: (b) => Object.assign(b, structuredClone(original)) } });
      }
      return guarded("nominee_register");
    }
    case "kyc_initiate":
    case "kyc_assertion_submit":
    case "account_link":
    case "payment_instruct":
    case "application_cancel":
    case "payment_report":
      return guarded(step.type);
    case "kyc_status_read": {
      const body = sim.compose("kyc_status_read");
      Object.assign(m(body), { consentId: c.consents["KYC"], identifiers: [{ type: "PAN", value: PAN }] });
      return k.send("kyc_status_read", body, { params: { issuerSubscriberId: t.issuer.subscriberId } });
    }
    case "payment_read":
      return k.send("payment_read", {}, { params: { applicationId: needApp() } });
    case "consent_withdraw": {
      const id = c.consents["DEPOSIT_BOOKING"];
      if (!id) throw new Error(`${step.key}: no DEPOSIT_BOOKING consent in this flow`);
      return k.send("consent_withdraw", sim.compose("consent_withdraw", { consentId: id }), { params: { consentId: id } });
    }
    default:
      throw new Error(`the investor app has no builder for ${step.type}`);
  }
}

/**
 * Sends the issuer-initiated step `step` of `flowId` on the application in `tx`, as the issuer of
 * `t` (whose model is `issuer`). Waits out a window that has not lapsed yet.
 */
export async function sendIssuerStep(t: RunTarget, issuer: IssuerModel, flowId: string, step: FlowStep, tx: string): Promise<Exchange[]> {
  const applicationId = issuer.applicationIn(tx);
  if (!applicationId) throw new Error(`${step.key}: no application in this flow yet`);
  for (;;) {
    const r = issuer.push(applicationId, step.type);
    if ("waitMs" in r) {
      await new Promise((res) => setTimeout(res, r.waitMs + 50));
      continue;
    }
    const sent: Exchange[] = [];
    for (const plan of r.plans) {
      const times = REDELIVERIES[flowId]?.[step.key] ?? 1;
      if (times === 1) {
        sent.push(await t.edge.send("DEPOSIT_ISSUER", plan));
        continue;
      }
      // The same message, byte for byte, delivered concurrently.
      const messageId = randomUUID();
      const timestamp = istTimestamp();
      const edit = { label: `redelivery: the same message_id and bytes, ${times} times`, apply: (b: JsonObject) => Object.assign(obj(b["context"]), { message_id: messageId, timestamp }) };
      sent.push(...(await Promise.all(Array.from({ length: times }, () => t.edge.send("DEPOSIT_ISSUER", { ...plan, body: structuredClone(plan.body), edit })))));
    }
    return sent;
  }
}
