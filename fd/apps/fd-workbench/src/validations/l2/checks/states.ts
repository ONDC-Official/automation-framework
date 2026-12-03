/** States: an issuer webhook whose step names a state (`userInputs.state`, `refundState`) must state it. */
import { obj } from "../../../utils/json.ts";
import type { Check } from "./check-context.ts";

export const states: Check = ({ kind, step, body }) => {
  const findings: string[] = [];
  if (kind !== "callback") return { findings };
  const want = step.scenario?.userInputs;
  const m = obj(body["message"]);
  const state = obj(m["application"])["state"];
  const refundState = obj(m["refund"])["state"];
  if (want?.state && state !== want.state) findings.push(`${step.key}: the flow expects the application ${want.state}; the issuer states ${String(state)}`);
  if (want?.refundState && refundState !== want.refundState) findings.push(`${step.key}: the flow expects the refund ${want.refundState}; the issuer states ${String(refundState)}`);
  return { findings, applied: Boolean(want?.state || want?.refundState) };
};
