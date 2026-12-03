/** Replays: a replayed request (`retry`, scenario 35) gets the answer the original got, unchanged. */
import { canonical, obj, parse } from "../../../utils/json.ts";
import type { Check } from "./check-context.ts";

export const replay: Check = ({ t, e, kind, step, body }) => {
  const findings: string[] = [];
  if ((kind !== "answer" && kind !== "ack") || !step.scenario?.retry) return { findings };
  const sentId = obj(parse(e.requestBody)["context"])["message_id"];
  const original = t.apiList.find((a) => a.action === e.action && a.messageId === sentId);
  if (!original) findings.push(`${step.key}: the replay has no original ${String(e.action)} in this flow to compare with`);
  else if (JSON.stringify(canonical(original.response)) !== JSON.stringify(canonical(body))) findings.push(`${step.key}: the replayed ${String(e.action)} got a different answer from the original; a replay must return the original answer unchanged`);
  return { findings, applied: true };
};
