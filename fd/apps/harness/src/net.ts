/**
 * HTTPS for the harness: a client, a receiver for callbacks and webhooks, a throwaway
 * self-signed certificate (the spec requires https:// URIs), and the ONDC Registry lookup.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request as httpsRequest } from "node:https";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Reply {
  status: number;
  body: string;
}

export function send(opts: { method: string; url: string; body?: string; headers?: Record<string, string>; insecure: boolean }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(opts.url, { method: opts.method, headers: opts.headers ?? {}, rejectUnauthorized: !opts.insecure }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.setTimeout(15_000, () => req.destroy(new Error(`timeout: ${opts.method} ${opts.url}`)));
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

/** A self-signed certificate for localhost, made with openssl. */
export function selfSigned(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), "fd-harness-tls-"));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", "/CN=FD harness (local)", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
    return { key: readFileSync(join(dir, "key.pem"), "utf8"), cert: readFileSync(join(dir, "cert.pem"), "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface Inbound {
  at: number;
  path: string;
  headers: IncomingMessage["headers"];
  body: string;
}

/** Receives POSTs, hands each to `answer`, and keeps them all. */
export async function receiver(answer: (m: Inbound) => Reply): Promise<{ origin: string; received: Inbound[]; close: () => Promise<void> }> {
  const received: Inbound[] = [];
  const server: Server = createServer(selfSigned(), (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const m: Inbound = { at: Date.now(), path: new URL(req.url ?? "/", "https://localhost").pathname, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
      received.push(m);
      const r = answer(m);
      res.writeHead(r.status, { "content-type": "application/json" }).end(r.body);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    origin: `https://localhost:${(server.address() as AddressInfo).port}`,
    received,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

/** ONDC Registry `v2.0/lookup`: the signing public key of `subscriberId`'s key `ukId`. */
export async function lookupKey(registry: string, subscriberId: string, ukId: string, insecure: boolean): Promise<string | undefined> {
  const r = await send({ method: "POST", url: registry, body: JSON.stringify({ subscriber_id: subscriberId, ukId }), headers: { "content-type": "application/json" }, insecure });
  if (r.status !== 200) return undefined;
  const list = JSON.parse(r.body) as { signing_public_key?: string; ukId?: string }[];
  return Array.isArray(list) ? list.find((x) => !x.ukId || x.ukId === ukId)?.signing_public_key : undefined;
}
