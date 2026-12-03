/** Declared checks: the step's `expect` lines (`$.path = <json>`, `$.path present`, `$.path absent`) hold on the participant's message. */
import { parseExpectation } from "../../../fd-mock-service/index.ts";
import { select } from "../../l1/jval.ts";
import type { Check } from "./check-context.ts";

export const declared: Check = ({ kind, step, body }) => {
  const findings: string[] = [];
  // An ACK says nothing about the step's content; its callback is checked.
  if (kind === "ack") return { findings };
  for (const x of step.scenario?.expect ?? []) {
    const c = parseExpectation(x);
    if (!c) continue;
    const hits = select(body, c.path);
    const present = hits.filter((h) => h.present);
    if (c.op === "present" && (hits.length === 0 || present.length !== hits.length)) findings.push(`${step.key}: ${c.path} must be present`);
    if (c.op === "absent" && present.length > 0) findings.push(`${step.key}: ${c.path} must be absent; it is ${JSON.stringify(present[0]!.value)}`);
    if (c.op === "=") {
      const bad = present.find((h) => JSON.stringify(h.value) !== JSON.stringify(c.value));
      if (present.length === 0) findings.push(`${step.key}: ${c.path} must be ${JSON.stringify(c.value)}; it is absent`);
      else if (bad) findings.push(`${step.key}: ${c.path} must be ${JSON.stringify(c.value)}; it is ${JSON.stringify(bad.value)}`);
    }
  }
  return { findings, applied: (step.scenario?.expect ?? []).length > 0 };
};
