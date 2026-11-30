/**
 * The L2 checks, one file per kind, run in this order on every participant message a flow step
 * expects (judge.ts). L0 (schema) and L1 (signature, envelope, protocol rules) are fd-edge's, on
 * every message; these are what only the flow knows, plus the protocol rules that span messages.
 *
 *   replay.ts     a replayed request gets the original answer, unchanged
 *   refusals.ts   expected and unexpected refusals; what 0011 and 0012 must carry
 *   states.ts     a webhook states the state its step names
 *   declared.ts   the step's own `expect` lines
 *   terms.ts      quotes and quoteDigests match the quote's terms (always)
 *
 * Adding a check: a file exporting a `Check`, added to this list, with a test that breaks it once.
 * A check the flow file must switch on reads its directive (directives.ts) from `step.scenario`.
 */
import type { Check } from "./context.ts";
import { declared } from "./declared.ts";
import { refusals } from "./refusals.ts";
import { replay } from "./replay.ts";
import { states } from "./states.ts";
import { terms } from "./terms.ts";

export const CHECKS: { name: string; check: Check }[] = [
  { name: "replay", check: replay },
  { name: "refusals", check: refusals },
  { name: "states", check: states },
  { name: "declared", check: declared },
  { name: "terms", check: terms },
];

export type { Check, Message, MessageKind } from "./context.ts";
export { expectedRefusal } from "./context.ts";
