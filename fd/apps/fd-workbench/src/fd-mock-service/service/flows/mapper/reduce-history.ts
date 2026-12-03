/**
 * The transaction's history, one entry per message (the mock's mapper/reduce-history.ts), and a step's
 * SUCCESS or ERROR.
 *
 * One difference, because FD is not Beckn: a step's subStatus. Beckn's is SUCCESS only for an
 * ACK (`message.ack.status`). An FD SYNC operation answers with its result instead of an ACK, so
 * SUCCESS also covers an answer without an `error` (HTTP 2xx).
 */
import type { ApiData } from "../../../types/cache-types.ts";
import type { ReducedApiData } from "../../../types/mapped-flow-types.ts";

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** SUCCESS for an ACK, or for an FD answer that carries no error. */
export function checkAnswer(response: unknown): "SUCCESS" | "ERROR" {
  if (!isObj(response)) return "ERROR";
  const ack = isObj(response["message"]) && isObj(response["message"]["ack"]) ? response["message"]["ack"]["status"] : undefined;
  if (ack === "ACK") return "SUCCESS";
  if (ack === "NACK" || isObj(response["error"])) return "ERROR";
  return isObj(response["message"]) ? "SUCCESS" : "ERROR";
}

/** reduce-history.ts: one entry per (action, messageId), its payloads collected. */
export function reduceApiDataList(list: ApiData[]): ReducedApiData[] {
  const map = new Map<string, ReducedApiData>();
  for (const item of list) {
    const key = `${item.action}|${item.messageId}`;
    const found = map.get(key);
    const subStatus = item.judged?.subStatus ?? checkAnswer(item.response);
    const findings = item.judged?.findings ?? [];
    if (found) {
      found.payloads.push({ payloadId: item.payloadId, response: item.response });
      if (subStatus === "ERROR") found.subStatus = "ERROR";
      if (findings.length) found.findings = [...(found.findings ?? []), ...findings];
    } else map.set(key, { entryType: "API", action: item.action, messageId: item.messageId, timestamp: item.timestamp, subStatus, ...(findings.length ? { findings } : {}), payloads: [{ payloadId: item.payloadId, response: item.response }] });
  }
  return [...map.values()];
}
