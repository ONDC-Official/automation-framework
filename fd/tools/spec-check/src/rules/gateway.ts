import type { JsonObject } from "@ondc-fd/fd-spec";
import { getAt, listActions } from "@ondc-fd/fd-spec";
import type { Finding, RuleDoc } from "../types.ts";

/**
 * Not consistency rules: these measure how far the spec is from what the ONDC gateway can route,
 * as the spec itself describes the gateway. They drive phase P9 (gateway for preprod and
 * production); the workbench runs without the gateway (option A).
 */
export const GATEWAY_RULES: RuleDoc[] = [
  { rule: "GW-01", category: "gateway", checks: "The gateway reads the action from the last URL segment (Context.action). Lists operations whose path does not end in their action name." },
  { rule: "GW-02", category: "gateway", checks: "A GET has no body and so no `context` for the gateway to read (Context). Lists GET operations." },
  { rule: "GW-03", category: "gateway", checks: "Broadcast `discovery_schemes_query` is SYNC, but a broadcast cannot return one synchronous answer (the gateway acknowledges a broadcast itself, Ack)." },
  { rule: "GW-04", category: "gateway", checks: "Operations served by a different server (the INDEX) than the participant's `subscriber_url`." },
];

export function checkGateway(doc: JsonObject): Finding[] {
  const f: Finding[] = [];
  const ops = listActions(doc).filter((a) => a.kind === "operation");
  const notRoutable = ops.filter((a) => a.action && a.address.split("/").pop() !== a.action);
  if (notRoutable.length > 0) {
    f.push({
      rule: "GW-01",
      severity: "info",
      category: "gateway",
      at: "/paths",
      message: `${notRoutable.length} of ${ops.length} operations cannot be routed by last URL segment: ${notRoutable
        .map((a) => `${a.method.toUpperCase()} ${a.address} → ${a.action}`)
        .join("; ")}`,
    });
  }
  const gets = ops.filter((a) => a.method === "get");
  if (gets.length > 0) {
    f.push({
      rule: "GW-02",
      severity: "info",
      category: "gateway",
      at: "/paths",
      message: `${gets.length} GET operations carry no context: ${gets.map((a) => a.action).join(", ")}`,
    });
  }
  const discovery = ops.find((a) => a.action === "discovery_schemes_query");
  const ifAction = getAt(doc, "/components/schemas/Context/if/properties/action/not/const");
  if (discovery?.mode === "SYNC" && ifAction === "discovery_schemes_query") {
    f.push({
      rule: "GW-03",
      severity: "info",
      category: "gateway",
      at: discovery.at,
      message: "discovery_schemes_query may be broadcast (Context allows it without bpp_id/bpp_uri) but is SYNC; no asynchronous answer (callback) is defined for a broadcast",
    });
  }
  const indexed = ops.filter((a) => a.servers !== undefined);
  if (indexed.length > 0) {
    f.push({
      rule: "GW-04",
      severity: "info",
      category: "gateway",
      at: "/paths",
      message: `${indexed.length} operations are served by another server: ${indexed.map((a) => `${a.action} (${a.callee})`).join(", ")}`,
    });
  }
  return f;
}
