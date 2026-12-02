/** The mock Registry's lookup: `POST /registry/lookup` or `/registry/v2.0/lookup` with `{subscriber_id, ukId}`. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody } from "@ondc-fd/fd-edge";
import type { MemoryRegistry } from "@ondc-fd/fd-edge";
import { json } from "./util.ts";

/** Handles a Registry lookup; false when the call is not one. */
export async function registryRoute(registry: MemoryRegistry, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (!(req.method === "POST" && /^\/registry\/(v2\.0\/)?lookup\/?$/.test(path))) return false;
  let q: { subscriber_id?: string; ukId?: string; unique_key_id?: string } = {};
  try {
    q = JSON.parse((await readBody(req, 1 << 20)).toString("utf8"));
  } catch {
    json(res, 400, { error: "body must be JSON: {subscriber_id, ukId}" });
    return true;
  }
  const ukId = q.ukId ?? q.unique_key_id;
  json(res, 200, registry.all().filter((r) => r.subscriber_id === q.subscriber_id && (ukId === undefined || r.ukId === ukId)));
  return true;
}
