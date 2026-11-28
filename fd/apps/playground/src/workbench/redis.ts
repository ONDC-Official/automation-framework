/**
 * A minimal Redis client (RESP2 over one TCP connection, commands answered in order), enough
 * for the workbench's shared cache: GET, SET (with EX), DEL, SELECT. The workbench's session,
 * transaction, flow-status and expectation records live in that Redis (DB 0), as the Beckn
 * services keep them.
 */
import { connect, type Socket } from "node:net";

type Reply = string | number | null | Reply[];

export class RedisClient {
  private socket: Socket | undefined;
  private buffer = Buffer.alloc(0);
  private readonly pending: { resolve: (r: Reply) => void; reject: (e: Error) => void }[] = [];
  private ready: Promise<void> | undefined;

  private readonly url: string;
  constructor(url: string) {
    this.url = url;
  }

  /** redis://[user:pass@]host:port[/db] */
  private connectOnce(): Promise<void> {
    if (this.ready) return this.ready;
    const u = new URL(this.url);
    const db = Number(u.pathname.replace(/^\//, "") || 0);
    this.ready = new Promise<void>((resolve, reject) => {
      const s = connect({ host: u.hostname, port: Number(u.port || 6379) });
      this.socket = s;
      s.on("data", (d) => this.onData(d));
      s.on("error", (e) => {
        for (const p of this.pending.splice(0)) p.reject(e);
        this.ready = undefined;
        reject(e);
      });
      s.on("close", () => {
        this.ready = undefined;
        for (const p of this.pending.splice(0)) p.reject(new Error("redis connection closed"));
      });
      s.once("connect", async () => {
        try {
          if (u.password) await this.raw(u.username ? ["AUTH", decodeURIComponent(u.username), decodeURIComponent(u.password)] : ["AUTH", decodeURIComponent(u.password)]);
          if (db) await this.raw(["SELECT", String(db)]);
          resolve();
        } catch (e) {
          reject(e as Error);
        }
      });
    });
    return this.ready;
  }

  private raw(args: string[]): Promise<Reply> {
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      const parts = [`*${args.length}\r\n`];
      for (const a of args) parts.push(`$${Buffer.byteLength(a)}\r\n${a}\r\n`);
      this.socket!.write(parts.join(""));
    });
  }

  async command(args: string[]): Promise<Reply> {
    await this.connectOnce();
    return this.raw(args);
  }

  private onData(d: Buffer) {
    this.buffer = Buffer.concat([this.buffer, d]);
    for (;;) {
      const parsed = parse(this.buffer, 0);
      if (!parsed) return;
      this.buffer = this.buffer.subarray(parsed.end);
      const p = this.pending.shift();
      if (!p) continue;
      if (parsed.value instanceof Error) p.reject(parsed.value);
      else p.resolve(parsed.value);
    }
  }

  async get(key: string): Promise<string | null> {
    return (await this.command(["GET", key])) as string | null;
  }
  async set(key: string, value: string, exSeconds?: number): Promise<void> {
    await this.command(exSeconds ? ["SET", key, value, "EX", String(exSeconds)] : ["SET", key, value]);
  }
  async del(key: string): Promise<void> {
    await this.command(["DEL", key]);
  }
  async getJson<T>(key: string): Promise<T | null> {
    const v = await this.get(key);
    return v === null ? null : (JSON.parse(v) as T);
  }
  async setJson(key: string, value: unknown, exSeconds?: number): Promise<void> {
    await this.set(key, JSON.stringify(value), exSeconds);
  }
  close(): void {
    this.socket?.end();
    this.socket = undefined;
    this.ready = undefined;
  }
}

/** Parses one RESP2 value at `at`; undefined when the buffer does not yet hold all of it. */
function parse(b: Buffer, at: number): { value: Reply | Error; end: number } | undefined {
  if (at >= b.length) return undefined;
  const lineEnd = b.indexOf("\r\n", at);
  if (lineEnd < 0) return undefined;
  const type = String.fromCharCode(b[at]!);
  const line = b.toString("utf8", at + 1, lineEnd);
  const next = lineEnd + 2;
  switch (type) {
    case "+":
      return { value: line, end: next };
    case "-":
      return { value: new Error(line), end: next };
    case ":":
      return { value: Number(line), end: next };
    case "$": {
      const len = Number(line);
      if (len < 0) return { value: null, end: next };
      if (b.length < next + len + 2) return undefined;
      return { value: b.toString("utf8", next, next + len), end: next + len + 2 };
    }
    case "*": {
      const n = Number(line);
      if (n < 0) return { value: null, end: next };
      const out: Reply[] = [];
      let pos = next;
      for (let i = 0; i < n; i++) {
        const item = parse(b, pos);
        if (!item) return undefined;
        if (item.value instanceof Error) return item;
        out.push(item.value);
        pos = item.end;
      }
      return { value: out, end: pos };
    }
    default:
      return { value: new Error(`unexpected RESP type ${type}`), end: b.length };
  }
}
