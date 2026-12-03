/**
 * What every journey check gets: one of the issuer's messages in a flow, and what the investor app
 * knows from the flow's messages before it (the ledger). A journey check judges what one step's
 * check cannot: the issuer's messages against each other across the flow (versions, the quote's
 * terms carried to the deposit, payments, refunds, state changes, consent withdrawal). Ported from
 * automation-fd-contract `src/engine/investor.ts` (the investor app judging the issuer).
 *
 * The journey is read from the flow's payloads in the order they were recorded. The ledger is
 * updated after the checks have run on each message (`record`).
 */
import { createHash } from "node:crypto";
import type { JsonObject } from "@ondc-fd/fd-transport";
import { isObj, obj } from "../../../utils/json.ts";

export type Json = JsonObject;

/** One message of the journey. */
export interface JMessage {
  /** The report's key for the payload it came from (`<action>_<n>`). */
  key: string;
  action: string;
  /** Who wrote this message: the investor app's request, or the issuer's answer, callback or webhook. */
  from: "INVESTOR_APP" | "DEPOSIT_ISSUER" | "INDEX";
  /** `request`: a request, callback or webhook body; `answer`: a SYNC answer to a request. */
  kind: "request" | "answer";
  body: Json;
  /** When it was sent (context.timestamp, else when it was recorded). */
  at: string;
  /** For the issuer's answer or callback: the investor app's request it answers. */
  request?: JMessage;
  /** For the issuer's answer or callback: the request was refused (an `error`). */
  refused: boolean;
}

export interface HeldApplication {
  version: number;
  state: string;
  quoteId?: string;
  quoteDigest?: string;
  snapshot?: Json;
}

/** What the investor app knows from the messages so far. */
export interface Ledger {
  applications: Map<string, HeldApplication>;
  /** applicationId → version → the hash of the application as first seen at that version. */
  versionsSeen: Map<string, Map<number, string>>;
  quotes: Map<string, Json>;
  payments: Map<string, Json>;
  refunds: Map<string, Json>;
  consents: Map<string, Json>;
  /** The investor app's application_cancel requests the issuer accepted. */
  cancels: JMessage[];
  /** applicationId → when the issuer first stated it REFUND_PENDING. */
  refundPendingAt: Map<string, number>;
}

/** Findings for one message, each `<problem> (<field path>)`; null when the check does not apply to it. */
export type JourneyCheck = (m: JMessage, l: Ledger) => string[] | null;

export const newLedger = (): Ledger => ({ applications: new Map(), versionsSeen: new Map(), quotes: new Map(), payments: new Map(), refunds: new Map(), consents: new Map(), cancels: [], refundPendingAt: new Map() });

export const msgOf = (b: Json): Json => obj(b["message"]);
export const correlationOf = (b: Json): Json => obj(obj(b["fdEnvelope"])["correlation"]);
export const errorOf = (m: JMessage): Json | undefined => {
  const e = m.kind === "answer" ? m.body["error"] : msgOf(m.body)["error"];
  return isObj(e) ? (e as Json) : undefined;
};
export const at = (field: string, ptr: string) => `${field} (${ptr})`;

export const TERMINAL_STATES = ["BOOKED", "REJECTED", "CANCELLED", "REFUNDED", "ABANDONED"];
/** States in which the investor's money has reached the issuer but no deposit exists yet. */
export const FUNDED_STATES = ["FUNDED", "VERIFICATION_PENDING"];
/** `RefundState`, in the order a refund moves through it. COMPLETED and FAILED are both final. */
export const REFUND_STATE_RANK: Record<string, number> = { PENDING: 0, INITIATED: 1, IN_PROGRESS: 2, COMPLETED: 3, FAILED: 3 };
/** An allowance for the two clocks' skew on a deadline. */
export const CLOCK_ALLOWANCE_MS = 5 * 60 * 1000;

/** Business days to the refund's `slaDeadline`: T+2 for an investor's cancellation, T+1 otherwise. */
export const refundSlaDays = (trigger: unknown) => (trigger === "INVESTOR_CANCELLATION" ? 2 : 1);

/** The end of "T+N business days" (Monday to Friday) from `from`, plus the clocks' allowance. */
export function businessBound(from: number, days: number): number {
  const d = new Date(from);
  let left = days;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    // Business days are counted in IST (UTC+05:30).
    const ist = new Date(d.getTime() + 330 * 60 * 1000).getUTCDay();
    if (ist !== 0 && ist !== 6) left--;
  }
  // The end of that business day, in IST.
  const ist = new Date(d.getTime() + 330 * 60 * 1000);
  ist.setUTCHours(23, 59, 59, 999);
  return ist.getTime() - 330 * 60 * 1000 + CLOCK_ALLOWANCE_MS;
}

const toPaise = (amount: string): bigint => {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!m) throw new Error(`not an amount: ${amount}`);
  const frac = (m[3] ?? "").padEnd(2, "0");
  if (frac.length > 2 && /[1-9]/.test(frac.slice(2))) throw new Error(`more than two decimals: ${amount}`);
  const v = BigInt(m[2]!) * 100n + BigInt(frac.slice(0, 2));
  return m[1] ? -v : v;
};
/** Two `Money` values are the same amount in the same currency (`"5.0"` equals `"5.00"`). */
export function moneyEqual(a: unknown, b: unknown): boolean {
  if (!isObj(a) || !isObj(b)) return false;
  if (a["currency"] !== b["currency"] || a["minorUnits"] !== b["minorUnits"]) return false;
  if (typeof a["amount"] !== "string" || typeof b["amount"] !== "string") return false;
  try {
    return toPaise(a["amount"]) === toPaise(b["amount"]);
  } catch {
    return false;
  }
}

const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v);
export const jsonEqual = (a: unknown, b: unknown) => canonical(a) === canonical(b);
export const bodyHash = (v: unknown) => createHash("sha256").update(canonical(v)).digest("hex");

/** Whether `destination` (as a response carries it) is the account `source` (the payment as the issuer stated it) names. */
export function sameAccount(destination: unknown, source: unknown): boolean {
  if (!isObj(destination) || !isObj(source)) return false;
  if (destination["accountDataType"] !== source["accountDataType"]) return false;
  if (source["accountDataType"] === "VPA") return typeof source["vpa"] === "string" && destination["vpa"] === source["vpa"];
  const last4 = (a: Record<string, unknown>) => (typeof a["accountNumber"] === "string" ? a["accountNumber"].slice(-4) : typeof a["maskedAccountNumber"] === "string" ? a["maskedAccountNumber"].slice(-4) : undefined);
  const ifscAgrees = destination["ifsc"] === undefined || source["ifsc"] === undefined || destination["ifsc"] === source["ifsc"];
  return last4(destination) !== undefined && last4(destination) === last4(source) && ifscAgrees;
}

/** Every identifier `value` in an object tree, as JSON Pointers (a response carries none). */
export function identifierValues(node: unknown, ptr = ""): string[] {
  const out: string[] = [];
  if (Array.isArray(node)) node.forEach((n, i) => out.push(...identifierValues(n, `${ptr}/${i}`)));
  else if (isObj(node)) {
    for (const [key, value] of Object.entries(node)) {
      if (key === "identifiers" && Array.isArray(value)) value.forEach((id, i) => isObj(id) && id["value"] !== undefined && out.push(`${ptr}/identifiers/${i}/value`));
      else out.push(...identifierValues(value, `${ptr}/${key}`));
    }
  }
  return out;
}

/** The payment instruction of an application, as the investor app last heard of it. */
export function paymentOf(l: Ledger, applicationId: unknown): Json | undefined {
  if (typeof applicationId !== "string") return undefined;
  const id = l.applications.get(applicationId)?.snapshot?.["paymentInstructionId"];
  if (typeof id === "string" && l.payments.has(id)) return l.payments.get(id);
  return [...l.payments.values()].find((p) => p["applicationId"] === applicationId);
}

/** Whether the investor's money reached the issuer for this application, as the investor app knows it. */
export const fundsRealised = (l: Ledger, applicationId: unknown) =>
  paymentOf(l, applicationId)?.["state"] === "REALISED" || (typeof applicationId === "string" && FUNDED_STATES.includes(l.applications.get(applicationId)?.state ?? ""));

/** Updates the ledger with what `m` says (after the checks have run on it). */
export function record(m: JMessage, l: Ledger): void {
  const msg = msgOf(m.body);
  if (m.from === "INVESTOR_APP") {
    // The investor app creates the application, on the quote it names.
    const app = obj(msg["application"]);
    if (m.action === "application_create" && typeof app["applicationId"] === "string") {
      const quoteId = typeof app["quoteId"] === "string" ? app["quoteId"] : (correlationOf(m.body)["quoteId"] as string | undefined);
      const quote = quoteId ? l.quotes.get(quoteId) : undefined;
      const digest = obj(quote?.["termsDigest"])["value"];
      l.applications.set(app["applicationId"], { version: 0, state: "DRAFT", ...(quoteId ? { quoteId } : {}), ...(typeof digest === "string" ? { quoteDigest: digest } : {}) });
    }
    return;
  }
  // The issuer's message.
  if (m.request?.action === "application_cancel" && !m.refused) l.cancels.push(m.request);
  for (const c of [...(Array.isArray(msg["consents"]) ? msg["consents"] : []), ...(isObj(msg["consent"]) ? [msg["consent"]] : [])]) {
    if (isObj(c) && typeof c["consentId"] === "string") l.consents.set(c["consentId"], structuredClone(c) as Json);
  }
  const quote = msg["quote"];
  if (isObj(quote) && typeof quote["quoteId"] === "string" && !l.quotes.has(quote["quoteId"])) {
    l.quotes.set(quote["quoteId"], structuredClone(quote) as Json);
    // A re-quote within an application: the application is now on the new quote.
    const applicationId = msgOf(m.request?.body ?? {})["applicationId"];
    const held = typeof applicationId === "string" ? l.applications.get(applicationId) : undefined;
    const digest = obj(quote["termsDigest"])["value"];
    if (held) {
      Object.assign(held, { quoteId: quote["quoteId"], ...(typeof digest === "string" ? { quoteDigest: digest } : {}) });
      // P-13 (fd/CLAUDE.md, to raise with the working group): the workbench's issuer re-binds the
      // application to the new quote without a version bump, so its snapshot at that version may change once.
      l.versionsSeen.get(applicationId as string)?.delete(held.version);
    }
  }
  const payment = msg["paymentInstruction"];
  if (isObj(payment) && typeof payment["paymentInstructionId"] === "string") l.payments.set(payment["paymentInstructionId"], structuredClone(payment) as Json);
  const refunds = [...(isObj(msg["refund"]) ? [msg["refund"]] : []), ...(Array.isArray(msg["refunds"]) ? msg["refunds"] : [])];
  for (const r of refunds) {
    if (!isObj(r) || typeof r["refundId"] !== "string") continue;
    const prior = l.refunds.get(r["refundId"]);
    if (!prior || (REFUND_STATE_RANK[String(r["state"])] ?? -1) >= (REFUND_STATE_RANK[String(prior["state"])] ?? -1)) l.refunds.set(r["refundId"], structuredClone(r) as Json);
  }
  const app = msg["application"];
  if (isObj(app) && typeof app["applicationId"] === "string" && Number.isInteger(app["version"])) {
    const id = app["applicationId"];
    const version = app["version"] as number;
    const seen = l.versionsSeen.get(id) ?? new Map<number, string>();
    if (!seen.has(version)) seen.set(version, bodyHash(app));
    l.versionsSeen.set(id, seen);
    if (app["state"] === "REFUND_PENDING" && !l.refundPendingAt.has(id)) l.refundPendingAt.set(id, Date.parse(m.at));
    // The highest version wins; an older snapshot arriving late is discarded (scenario 38).
    const held = l.applications.get(id);
    if (held && version > held.version) Object.assign(held, { version, state: String(app["state"]), snapshot: structuredClone(app) as Json });
  }
}
