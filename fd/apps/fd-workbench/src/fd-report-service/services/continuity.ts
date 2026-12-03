/**
 * The cross-call continuity checks the report service runs on every Beckn domain's messages
 * (automation-report-service `validations/shared/flowContinuityValidators.ts`, from Pramaan's
 * commonBussiness.js), with the same wording, for FD's contexts:
 *
 *   timestamp      strictly after the previous call's. FD: requests only, and not a deliberate
 *                  replay; the issuer's callbacks and webhooks may arrive out of order (scenario 38)
 *   bap identity   bap_id and bap_uri as the flow's first call declared them
 *   bpp identity   bpp_id and bpp_uri as the flow's first call declared them (FD has no on_search:
 *                  the issuer is known from the first message)
 */
import type { JsonObject } from "@ondc-fd/fd-transport";

export interface Lines {
  passed: string[];
  failed: string[];
}

/** `current` against `prior`, the contexts of the flow's earlier messages in order. */
export function continuity(current: JsonObject, prior: JsonObject[], opts: { timestamp: boolean }): Lines {
  const passed: string[] = [];
  const failed: string[] = [];
  if (prior.length === 0) return { passed, failed };
  if (opts.timestamp) {
    const currentTs = current["timestamp"];
    const previousTs = prior[prior.length - 1]!["timestamp"];
    const cur = Date.parse(String(currentTs));
    const prev = Date.parse(String(previousTs));
    if (typeof currentTs === "string" && typeof previousTs === "string" && !Number.isNaN(cur) && !Number.isNaN(prev)) {
      if (cur <= prev) failed.push(`context.timestamp '${currentTs}' must be strictly after the previous call's timestamp '${previousTs}'`);
      else passed.push(`context.timestamp '${currentTs}' is strictly after the previous call's timestamp`);
    }
  }
  const first = prior[0]!;
  for (const [id, uri] of [["bap_id", "bap_uri"], ["bpp_id", "bpp_uri"]] as const) {
    const firstWith = prior.find((c) => typeof c[id] === "string") ?? first;
    if (typeof firstWith[id] === "string" && typeof current[id] === "string" && current[id] !== firstWith[id]) failed.push(`context.${id} changed mid-flow: was '${String(firstWith[id])}' at the first call, now '${String(current[id])}'`);
    else if (typeof firstWith[id] === "string") passed.push(`context.${id} is stable since the first call ('${String(firstWith[id])}')`);
    if (typeof firstWith[uri] === "string" && typeof current[uri] === "string" && current[uri] !== firstWith[uri]) failed.push(`context.${uri} changed mid-flow: was '${String(firstWith[uri])}' at the first call, now '${String(current[uri])}'`);
    else if (typeof firstWith[uri] === "string") passed.push(`context.${uri} is stable since the first call`);
  }
  return { passed, failed };
}
