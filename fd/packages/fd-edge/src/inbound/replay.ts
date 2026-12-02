/**
 * The replay store (idempotency): the answer to every accepted message, by sender, recipient,
 * action and message_id, kept while the message could still be accepted (timestamp + ttl + skew).
 * The same message again gets its original answer; the same message_id with another body is
 * refused; a concurrent duplicate waits for the first answer.
 */
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import { Rejection } from "./rejection.ts";

export interface Stored {
  digest: string;
  status: number;
  body: string;
  seq: number;
  /**
   * When the message stops being valid (timestamp + ttl + skew). After that any copy of it is
   * refused as MESSAGE_EXPIRED, which is checked before the replay store, so the record can go.
   */
  validUntilMs: number;
}

/** Sweep the store at most this often. */
const SWEEP_EVERY_MS = 60_000;

export class ReplayStore {
  private readonly seen = new Map<string, Stored>();
  /** Messages being processed, so a concurrent duplicate waits for and replays the first answer. */
  private readonly pending = new Map<string, { digest: string; done: Promise<Stored | undefined>; settle: (s: Stored | undefined) => void }>();
  private lastSweep = 0;
  private readonly now: () => Date;
  constructor(now: () => Date) {
    this.now = now;
  }

  /**
   * The stored answer to replay for this message, if it is a repeat. Throws MESSAGE_ID_REUSED when
   * the message_id came with another body (stored, or being processed).
   */
  async lookup(key: string, digest: string, messageId: string, codes: ErrorCodes): Promise<Stored | undefined> {
    const inFlight = this.pending.get(key);
    const prior = this.seen.get(key) ?? (inFlight && inFlight.digest === digest ? await inFlight.done : undefined);
    if (prior) {
      if (prior.digest === digest) return prior;
      throw new Rejection(codes.transport("MESSAGE_ID_REUSED"), `message_id ${messageId} was used with a different body (exchange #${prior.seq})`, "/context/message_id");
    }
    if (inFlight && inFlight.digest !== digest) throw new Rejection(codes.transport("MESSAGE_ID_REUSED"), `message_id ${messageId} is being processed with a different body`, "/context/message_id");
    return undefined;
  }

  /** Marks the message as being processed, so a concurrent duplicate waits for its answer. */
  reserve(key: string, digest: string): void {
    let settle: (s: Stored | undefined) => void = () => undefined;
    const done = new Promise<Stored | undefined>((r) => (settle = r));
    this.pending.set(key, { digest, done, settle });
  }

  /** Keeps the answer; a waiting duplicate replays it. */
  commit(key: string, stored: Stored): void {
    this.sweep();
    this.seen.set(key, stored);
    const p = this.pending.get(key);
    this.pending.delete(key);
    p?.settle(stored);
  }

  /** A refused message keeps nothing, so a retry is checked afresh; a waiting duplicate is processed on its own. */
  release(key: string): void {
    const p = this.pending.get(key);
    this.pending.delete(key);
    p?.settle(undefined);
  }

  /** Answers to messages still inside their validity window, for a restart. */
  snapshot(): [string, Stored][] {
    this.sweep(true);
    return [...this.seen].map(([k, v]) => [k, { ...v }]);
  }

  /** Restores what `snapshot()` wrote; records already expired are dropped. */
  restore(entries: [string, Stored][]): void {
    const now = Date.now();
    for (const [k, v] of entries) if (v && typeof v.validUntilMs === "number" && v.validUntilMs > now) this.seen.set(k, { ...v });
  }

  size(): number {
    this.sweep(true);
    return this.seen.size;
  }

  /**
   * Drops records whose message can no longer be accepted. Exact, not a fixed retention: a copy
   * after timestamp + ttl is refused as MESSAGE_EXPIRED before the store is consulted.
   */
  private sweep(force = false): void {
    const now = this.now().getTime();
    if (!force && now - this.lastSweep < SWEEP_EVERY_MS) return;
    this.lastSweep = now;
    for (const [k, v] of this.seen) if (v.validUntilMs < now) this.seen.delete(k);
  }
}
