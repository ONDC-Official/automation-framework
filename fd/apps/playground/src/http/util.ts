/** Small HTTP helpers shared by the playground's routers. */
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody } from "@ondc-fd/fd-edge";
import type { JsonObject } from "@ondc-fd/fd-edge";

/** Writes `value` as pretty JSON with `status`. */
export const json = (res: ServerResponse, status: number, value: unknown): void => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value, null, 2));
};

/** A call from this machine. */
export const isLoopback = (req: IncomingMessage): boolean => {
  const a = req.socket.remoteAddress ?? "";
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
};

/** Compares a given token with the expected one in constant time. */
export function tokenMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The `x-fd-control-token` header, or "". */
export const tokenHeader = (req: IncomingMessage): string => (typeof req.headers["x-fd-control-token"] === "string" ? req.headers["x-fd-control-token"] : "");

/** The body as a JSON object (`{}` when empty); throws on bad JSON. */
export const readJson = async (req: IncomingMessage, limit: number): Promise<JsonObject> => JSON.parse((await readBody(req, limit)).toString("utf8") || "{}") as JsonObject;

export type Reply = (status: number, body: unknown) => void;
