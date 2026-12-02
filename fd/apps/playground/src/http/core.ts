/**
 * The workbench's own control endpoints: its description (`/info`), participants, the action list
 * and composer, sending one message, the business clock, and the evidence log (`/exchanges`, `/events`).
 */
import type { Evidence, Exchange, FdEdge, Identity, JsonObject } from "@ondc-fd/fd-edge";
import type { Role, RouteTable } from "@ondc-fd/fd-routes";
import type { Simulator } from "@ondc-fd/fd-simulator";
import { TestClock } from "@ondc-fd/fd-simulator";
import type { Templates } from "@ondc-fd/fd-templates";
import { istTimestamp } from "@ondc-fd/fd-wire";
import type { ParticipantDirectory } from "../registration.ts";
import type { ControlRouter } from "./control.ts";

export interface CoreParts {
  origin: string;
  routes: RouteTable;
  templates: Templates;
  edge: () => FdEdge;
  evidence: Evidence;
  simulator: Simulator;
  clock: TestClock;
  identities: Record<Role, Identity>;
  directory: ParticipantDirectory;
  /** The TLS certificate counterparties should trust, when the playground serves HTTPS. */
  certPath?: string;
}

export function coreRouter(p: CoreParts): ControlRouter {
  return async ({ req, res, method, sub, url, body, reply }) => {
    if (method === "GET" && sub === "/info") {
      reply(200, {
        spec: p.routes.spec,
        release: p.edge().release,
        origin: p.origin,
        registry: { lookup: `${p.origin}/registry/v2.0/lookup` },
        tls: p.certPath ? { certificate: p.certPath } : null,
        workbench: Object.values(p.identities).map((i) => ({ role: i.role, subscriber_id: i.subscriberId, ukId: i.uniqueKeyId, signing_public_key: i.publicKey, subscriber_url: i.uri })),
      });
      return true;
    }
    if (sub === "/participants") {
      if (method === "GET") return (reply(200, p.directory.list()), true);
      if (method === "POST") {
        const r = p.directory.registerFromBody(await body());
        return (reply(r.status, r.body), true);
      }
    }
    const del = /^\/participants\/([^/]+)$/.exec(sub);
    if (del && method === "DELETE") {
      const id = decodeURIComponent(del[1]!);
      if (!p.directory.remove(id)) return (reply(400, { error: `${id} is the workbench's own subscriber id` }), true);
      return (reply(200, { removed: id }), true);
    }
    if (method === "GET" && sub === "/actions") {
      reply(
        200,
        p.routes.routes.map((r) => ({
          action: r.action,
          kind: r.kind,
          method: r.method,
          path: r.path,
          mode: r.mode,
          sender: r.sender,
          receiver: r.receiver,
          pathParams: r.pathParams,
          request: p.templates.templates[r.action]?.request?.source ?? null,
          response: p.templates.templates[r.action]?.response?.source ?? null,
        })),
      );
      return true;
    }
    const compose = /^\/compose\/([a-z0-9_]+)$/.exec(sub);
    if (compose && method === "GET") {
      try {
        reply(200, p.simulator.compose(compose[1]!));
      } catch (e) {
        reply(404, { error: (e as Error).message });
      }
      return true;
    }
    if (method === "POST" && sub === "/send") {
      reply(...(await send(p, await body())));
      return true;
    }
    if (sub === "/clock" && (method === "GET" || method === "POST")) {
      // The issuer's business clock. POST {"advance": "PT46M"} or {"advanceMs": n} moves it on; {"reset": true} returns to real time.
      if (method === "POST") {
        const b = await body();
        try {
          if (b["reset"] === true) p.clock.reset();
          else if (typeof b["advance"] === "string") p.clock.advance(TestClock.durationMs(b["advance"] as string));
          else if (typeof b["advanceMs"] === "number") p.clock.advance(b["advanceMs"] as number);
          else return (reply(400, { error: 'send {"advance": "PT46M"}, {"advanceMs": 2760000} or {"reset": true}' }), true);
        } catch (e) {
          return (reply(400, { error: (e as Error).message }), true);
        }
      }
      reply(200, { now: istTimestamp(p.clock.now()), offsetMs: p.clock.offset });
      return true;
    }
    if (method === "GET" && sub === "/exchanges") {
      reply(200, p.evidence.since(Number(url.searchParams.get("since") ?? 0)));
      return true;
    }
    if (method === "GET" && sub === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": connected\n\n");
      const off = p.evidence.onRecord((e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
      req.on("close", off);
      return true;
    }
    return false;
  };
}

/** `POST /control/send`: the workbench sends one request to a registered participant. */
async function send(p: CoreParts, b: JsonObject): Promise<[number, unknown]> {
  const action = String(b["action"] ?? "");
  let r;
  try {
    r = p.edge().route(action);
  } catch {
    return [400, { error: `no action ${action}` }];
  }
  if (r.sender === "INDEX" || !p.identities[r.sender]) return [400, { error: `the workbench cannot send ${action}` }];
  const to = p.directory.find(String(b["to"]));
  if (!to || typeof b["to"] !== "string") return [400, { error: `no registered participant ${String(b["to"])}` }];
  if (to.role !== r.receiver) return [400, { error: `${action} goes to a ${r.receiver}; ${to.subscriber_id} is registered as ${to.role}` }];
  const params = (b["params"] as Record<string, string> | undefined) ?? {};
  const missing = r.pathParams.filter((x) => !params[x]);
  if (missing.length > 0) return [400, { error: `path parameters needed: ${missing.join(", ")}` }];
  if (r.kind === "callback") return [400, { error: `${action} is a callback; the workbench sends it in reply to a request` }];
  const body = r.method === "POST" ? ((b["body"] as JsonObject | undefined) ?? p.simulator.compose(action, params)) : {};
  const exchange: Exchange = await p.edge().send(r.sender, { action, toUri: to.subscriber_url!, toSubscriberId: to.subscriber_id, body, params });
  return [200, exchange];
}
