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
import type { JMessage, JourneyCheck } from "./context.ts";
import { newLedger, record } from "./context.ts";
import { actionRequired } from "./action-required.ts";
import { application } from "./application.ts";
import { cancellation } from "./cancellation.ts";
import { deposit } from "./deposit.ts";
import { payment } from "./payment.ts";
import { quote } from "./quote.ts";
import { refund } from "./refund.ts";
import { stateChange } from "./state-change.ts";
import { withdrawal } from "./withdrawal.ts";

export const JOURNEY_CHECKS: { name: string; check: JourneyCheck }[] = [
  { name: "application", check: application },
  { name: "quote", check: quote },
  { name: "payment", check: payment },
  { name: "deposit", check: deposit },
  { name: "refund", check: refund },
  { name: "cancellation", check: cancellation },
  { name: "state-change", check: stateChange },
  { name: "action-required", check: actionRequired },
  { name: "withdrawal", check: withdrawal },
];

/** Runs every journey check on the issuer's messages of one flow, in order: `<key>: <finding>` lines. */
export function judgeJourney(messages: JMessage[]): string[] {
  const l = newLedger();
  const out: string[] = [];
  for (const m of messages) {
    if (m.from === "DEPOSIT_ISSUER") for (const { check } of JOURNEY_CHECKS) for (const f of check(m, l)) out.push(`${m.key}: ${f}`);
    record(m, l);
  }
  return out;
}

export type { JMessage, JourneyCheck } from "./context.ts";
