import { appendFileSync } from "node:fs";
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
  findings: Finding[];
  error?: string;
}

/** The evidence log: in memory (bounded), streamed to listeners, and optionally appended to a JSONL file. */
export class Evidence {
  private readonly items: Exchange[] = [];
  private readonly listeners = new Set<(e: Exchange) => void>();
  private seq = 0;
  private readonly limit: number;
  private readonly file: string | undefined;

  constructor(opts: { limit?: number; file?: string } = {}) {
    this.limit = opts.limit ?? 2000;
    this.file = opts.file;
  }

  record(e: Omit<Exchange, "seq" | "at">): Exchange {
    const item: Exchange = { seq: ++this.seq, at: new Date().toISOString(), ...e };
    this.items.push(item);
    if (this.items.length > this.limit) this.items.shift();
    if (this.file) appendFileSync(this.file, JSON.stringify(item) + "\n");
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
