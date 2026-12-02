/**
 * Door 1: the protocol paths. The website's api-service paths (`/api-service/ONDC:FIS14:FD/<version>/seller`
 * is the workbench's issuer, `/buyer` its investor app, and `test/<action>` validates a pasted payload),
 * and the standalone FD paths under FD_BASE_PATH. Every message goes through fd-edge.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { FD_BASE_PATH, readBody, SEGMENT_OF } from "@ondc-fd/fd-edge";
import type { FdEdge } from "@ondc-fd/fd-edge";
import type { Role } from "@ondc-fd/fd-routes";
import { API_BASE, API_SEGMENT } from "../workbench/routes.ts";
import { validatePayload } from "../workbench/validate.ts";
import type { ValidateDeps } from "../workbench/validate.ts";
import { json } from "./util.ts";

export interface ProtocolDoor {
  edge: () => FdEdge;
  origin: string;
  /** Present when the workbench serves the website's api-service paths. */
  validation?: ValidateDeps;
}

/** Handles a protocol path; false when `path` is not one. */
export async function protocolRoute(d: ProtocolDoor, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const full = `${d.origin}${req.url ?? ""}`;
  if (d.validation && path.startsWith(`${API_BASE}/`)) {
    const [segment = "", ...rest] = path.slice(API_BASE.length + 1).split("/");
    if (segment === "test" && req.method === "POST" && rest.length === 1) {
      // The website's payload validation (api-service test/<action>), for FD.
      let body: unknown;
      try {
        body = JSON.parse((await readBody(req, 1 << 20)).toString("utf8"));
      } catch {
        body = undefined;
      }
      json(res, 200, await validatePayload(d.validation, decodeURIComponent(rest[0]!), body));
      return true;
    }
    const role = (Object.keys(API_SEGMENT) as Role[]).find((r) => API_SEGMENT[r] === segment);
    if (role) {
      await d.edge().handle(req, res, `/${SEGMENT_OF[role]}/${rest.join("/")}`, full);
      return true;
    }
  }
  if (path.startsWith(`${FD_BASE_PATH}/`)) {
    await d.edge().handle(req, res, path.slice(FD_BASE_PATH.length), full);
    return true;
  }
  return false;
}
