/**
 * The journey checks, one file per kind, run in this order on each of the issuer's messages in a
 * flow, with what the investor app knows from the messages before it (context.ts). They judge the
 * issuer under test (a BPP session); ported from automation-fd-contract `src/engine/investor.ts`.
 *
 *   application.ts      the application: created in the flow, identifiers masked, versions, its quote
 *   quote.ts            a quote's validity window and terms; a quoteId never reused
 *   payment.ts          a payment instruction is for the quoted principal
 *   deposit.ts          the deposit carries the quote's terms
 *   refund.ts           refunds, and payment_read listing them
 *   cancellation.ts     an accepted cancellation, with and without funds realised
 *   state-change.ts     terminal states, rejections, obliged party and SLA deadline
 *   action-required.ts  an action required is a stall
 *   withdrawal.ts       a consent withdrawn and its consequences
 *
 * Adding a check: a file exporting a `JourneyCheck`, added to this list, with a test that breaks it once.
 */
import type { JMessage, JourneyCheck } from "./journey-context.ts";
import { newLedger, record } from "./journey-context.ts";
import { actionRequired } from "./action-required.ts";
import { application } from "./application.ts";
import { cancellation } from "./cancellation.ts";
import { deposit } from "./deposit.ts";
import { payment } from "./payment.ts";
import { quote } from "./quote.ts";
import { refund } from "./refund.ts";
import { stateChange } from "./state-change.ts";
import { withdrawal } from "./withdrawal.ts";

/** Each kind, with the rule id and title the report shows (`[<flow>] <id>: …`, as Beckn's L2 lines). */
export const JOURNEY_CHECKS: { name: string; id: string; title: string; check: JourneyCheck }[] = [
  { name: "application", id: "FD-APP-001", title: "the application is the one created, identifiers masked, its version moved by exactly one, on the quote held", check: application },
  { name: "quote", id: "FD-QOT-001", title: "the quote is on the terms asked for, valid at least 30 minutes, its quoteId never reused", check: quote },
  { name: "payment", id: "FD-PAY-001", title: "the payment instruction is for the quoted principal", check: payment },
  { name: "deposit", id: "FD-DEP-001", title: "the deposit carries the quote's terms, unchanged", check: deposit },
  { name: "refund", id: "FD-RFD-001", title: "the refund returns the realised amount to the source account, within its SLA, and payment_read lists it", check: refund },
  { name: "cancellation", id: "FD-CAN-001", title: "the cancellation leaves the application CANCELLED, or REFUND_PENDING on the issuer when funds were realised", check: cancellation },
  { name: "state-change", id: "FD-STA-001", title: "the state change keeps terminal states, coded rejections, and names who owes the next move and by when", check: stateChange },
  { name: "action-required", id: "FD-ACT-001", title: "the action required is a stall with a deadline ahead", check: actionRequired },
  { name: "withdrawal", id: "FD-CON-001", title: "the withdrawn consent states one outcome per data category, as disclosed at capture", check: withdrawal },
];

/** What the journey checks say about each of the issuer's messages, by the report's message key. */
export interface JourneyLines {
  passed: string[];
  failed: string[];
}

/**
 * Runs every journey check on the issuer's messages of one flow, in order. For each message
 * key: a passed line for each check that applied and found nothing, a failed line per finding,
 * as `[<flowId>] <rule id>: …`.
 */
export function judgeJourney(messages: JMessage[], flowId: string): Map<string, JourneyLines> {
  const l = newLedger();
  const out = new Map<string, JourneyLines>();
  for (const m of messages) {
    if (m.from === "DEPOSIT_ISSUER") {
      const lines = out.get(m.key) ?? { passed: [], failed: [] };
      for (const { id, title, check } of JOURNEY_CHECKS) {
        const found = check(m, l);
        if (found === null) continue;
        if (found.length === 0) lines.passed.push(`[${flowId}] ${id}: ${title}`);
        else for (const f of found) lines.failed.push(`[${flowId}] ${id}: ${f}`);
      }
      if (lines.passed.length || lines.failed.length) out.set(m.key, lines);
    }
    record(m, l);
  }
  return out;
}

export type { JMessage, JourneyCheck } from "./journey-context.ts";
