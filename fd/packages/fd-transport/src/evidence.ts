import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "./types.ts";

/**
 * One exchange on the wire, as it happened: the request line, the headers that matter, both
 * bodies verbatim, the status, the time taken, and what the edge found wrong with it.
 */
export interface Exchange {
  seq: number;
  at: string;
  /** `in`: a counterparty called the workbench. `out`: the workbench called a counterparty. */
  direction: "in" | "out";
  /** The workbench role on this exchange. */
  role: string;
  /** The participant on the other side: the addressee of an outbound message, the signer of an inbound one. */
  counterparty?: string;
  /** False when `counterparty` is only what an inbound message claimed (its signature did not verify). */
  counterpartyVerified?: boolean;
  action: string | null;
  method: string;
  url: string;
  authorization?: string;
  requestBody: string;
  status: number | null;
  responseBody: string;
  durationMs: number;
  messageId?: string;
  transactionId?: string;
  inReplyTo?: string;
  /** Set when the edge answered with a stored response to a repeated message_id. */
  replayOf?: number;
  /** The deliberate deviation this outbound message carried, if any. */
  fault?: string;
  /** A conforming edit the workbench made to this message (OutboundPlan.edit), if any. */
  edit?: string;
  findings: Finding[];
  error?: string;
}

/**
 * The evidence log: in memory (bounded), streamed to listeners, and optionally appended to a JSONL
 * file. `redact` (e.g. masking personal data) is applied to what is written to the file; the
 * in-memory copy stays as received, for the live console on this machine.
 */
export class Evidence {
  private readonly items: Exchange[] = [];
  private readonly listeners = new Set<(e: Exchange) => void>();
  private seq = 0;
  private readonly limit: number;
  private readonly file: string | undefined;
  private readonly redact: ((e: Exchange) => Exchange) | undefined;

  constructor(opts: { limit?: number; file?: string; redact?: (e: Exchange) => Exchange } = {}) {
    this.limit = opts.limit ?? 2000;
    this.file = opts.file;
    this.redact = opts.redact;
  }

  record(e: Omit<Exchange, "seq" | "at">): Exchange {
    const item: Exchange = { seq: ++this.seq, at: new Date().toISOString(), ...e };
    this.items.push(item);
    if (this.items.length > this.limit) this.items.shift();
    if (this.file) appendFileSync(this.file, JSON.stringify(this.redact ? this.redact(item) : item) + "\n");
    traceExchange(item);
    for (const l of this.listeners) l(item);
    return item;
  }

  since(seq = 0): Exchange[] {
    return this.items.filter((e) => e.seq > seq);
  }

  onRecord(listener: (e: Exchange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/**
 * Evidence-based traceability. With FD_TRACE_DIR set (the test run in CI), every exchange adds
 * one line to <dir>/exchanges-<pid>.jsonl: its action, direction, whether it conformed (it was
 * delivered, carried no deliberate fault, and the edge found nothing wrong with it) and the
 * error codes it carried where a refusal goes (a NACK's error, message.error). No body, URL or identifier is written. `npm run trace --
 * --evidence <dir>` turns these into action and error coverage.
 */
function traceExchange(e: Exchange): void {
  const dir = process.env["FD_TRACE_DIR"];
  if (!dir || !e.action) return;
  // A refusal is where the spec puts one: a NACK's `error`, or `message.error` on a callback or answer.
  const codes = new Set<string>();
  const codeAt = (text: string, path: string[]) => {
    try {
      let v: unknown = JSON.parse(text);
      for (const k of path) v = v !== null && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
      if (typeof v === "string") codes.add(v);
    } catch {
      /* not JSON */
    }
  };
  codeAt(e.responseBody, ["error", "code"]);
  codeAt(e.responseBody, ["message", "error", "code"]);
  codeAt(e.requestBody, ["message", "error", "code"]);
  const conforming = e.status !== null && !e.fault && e.findings.every((f) => f.severity !== "error");
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, `exchanges-${process.pid}.jsonl`), JSON.stringify({ action: e.action, direction: e.direction, conforming, codes: [...codes].sort() }) + "\n");
}
