/**
 * Door 2: the control API (`/control/*`). One gate checks the control token, then each router is
 * tried in turn. The routers are given by the composition root (playground.ts): the workbench's own
 * (core.ts, workbench/routes.ts) and the standalone console's (lab/). Open for new routers, closed
 * for change.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { JsonObject } from "@ondc-fd/fd-edge";
import type { Reply } from "./util.ts";
import { json, readJson, tokenMatches } from "./util.ts";

/** One control call, as every router sees it. `sub` is the path after `/control`. */
export interface ControlCall {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  sub: string;
  url: URL;
  body: () => Promise<JsonObject>;
  reply: Reply;
}

/** Handles the call and returns true, or returns false when the path is not its own. */
export type ControlRouter = (c: ControlCall) => Promise<boolean>;

/** The control API: the token gate, then the routers in order, then 404. */
export function controlApi(token: string, routers: ControlRouter[]): (req: IncomingMessage, res: ServerResponse, sub: string, url: URL) => Promise<void> {
  return async (req, res, sub, url) => {
    const method = req.method ?? "GET";
    // Everything but the public description needs the control token: header, or ?token= for an EventSource or a link.
    if (!(method === "GET" && sub === "/info")) {
      const h = req.headers["x-fd-control-token"];
      const given = typeof h === "string" ? h : (url.searchParams.get("token") ?? "");
      if (!tokenMatches(given, token)) return json(res, 401, { error: "the control API needs the playground's control token (X-FD-Control-Token header, or ?token=)" });
    }
    const call: ControlCall = { req, res, method, sub, url, body: () => readJson(req, 16 << 20), reply: (status, b) => json(res, status, b) };
    for (const r of routers) if (await r(call)) return;
    json(res, 404, { error: `no control endpoint ${method} ${sub}` });
  };
}
