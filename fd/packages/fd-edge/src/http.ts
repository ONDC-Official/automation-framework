import { request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";

export class BodyTooLargeError extends Error {}

/** Reads a request body as raw bytes, refusing more than `limit`. */
export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(new BodyTooLargeError(`body exceeds ${limit} bytes`));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!done) {
        done = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on("error", (e) => {
      if (!done) {
        done = true;
        reject(e);
      }
    });
  });
}

export interface HttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  durationMs: number;
}

export interface RequestOptions {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** Accept a self-signed certificate (local playground counterparties only). */
  insecureTls?: boolean;
}

/** One HTTP(S) exchange. Never throws for an HTTP status; throws for a network failure or timeout. */
export function request(opts: RequestOptions): Promise<HttpResult> {
  const url = new URL(opts.url);
  const started = Date.now();
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  const body = opts.body === undefined ? undefined : Buffer.from(opts.body, "utf8");
  return new Promise((resolve, reject) => {
    const req = send(
      url,
      {
        method: opts.method,
        headers: { ...(opts.headers ?? {}), ...(body ? { "content-length": String(body.length) } : {}) },
        rejectUnauthorized: !opts.insecureTls,
        timeout: opts.timeoutMs ?? 10_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8"), durationMs: Date.now() - started }),
        );
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error(`timed out after ${opts.timeoutMs ?? 10_000} ms`)));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
