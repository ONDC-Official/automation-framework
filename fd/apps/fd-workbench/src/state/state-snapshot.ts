/**
 * Keeps the FD workbench's own state across a restart, in the shared Redis the website uses.
 *
 * The website's records (sessions, transactions, expectations, flow status) are in Redis already.
 * What the FD workbench holds besides them is kept here: what its issuer holds (applications,
 * quotes, consents, deposits, grievances, servicing requests: so a flow, or a deposit read weeks
 * after booking, survives a restart), what the flows remember per transaction (WorkbenchMemory), and
 * the transport's replay store (so a message replayed after a restart still gets its original answer).
 *
 *   key      FD_WORKBENCH_STATE::<the workbench issuer's subscriber_id>, one JSON value (STATE_FORMAT)
 *   written  shortly after each recorded message (batched), and on close
 *   expiry   30 days, renewed on every write: long journeys keep their objects, nothing stays forever
 *
 * One value for the whole workbench suits one FD workbench instance. Several instances would need
 * per-object keys and a lock (ADR 0001); the snapshot/restore boundary stays the same.
 */
import type { FdTransport, Stored } from "@ondc-fd/fd-transport";
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { RedisCache } from "../cache/redis-cache.ts";

/** Something whose state is kept: the issuer model, the workbench memory. */
export interface Snapshottable {
  snapshot(): JsonObject;
  restore(snapshot: JsonObject): void;
}

export interface SnapshotParts {
  issuer: Snapshottable;
  memory: Snapshottable;
  transport: Pick<FdTransport, "replaySnapshot" | "restoreReplays">;
}

export const STATE_TTL_SECONDS = 30 * 24 * 3600;
/** The kept value's shape. 2: `memory` (WorkbenchMemory) replaced format 1's `engine`; a format 1 value is refused whole. */
export const STATE_FORMAT = 2;
const SAVE_AFTER_MS = 200;

export class StateSnapshot {
  private readonly redis: RedisCache;
  private readonly key: string;
  private readonly parts: SnapshotParts;
  private timer: NodeJS.Timeout | undefined;
  private saving: Promise<void> = Promise.resolve();

  constructor(redis: RedisCache, workbenchId: string, parts: SnapshotParts) {
    this.redis = redis;
    this.key = `FD_WORKBENCH_STATE::${workbenchId}`;
    this.parts = parts;
  }

  /** Reads back what was kept. Returns whether there was anything; a state it cannot read is reported and left alone. */
  async restore(): Promise<boolean> {
    const s = await this.redis.getJson<{ format: number; issuer: JsonObject; memory: JsonObject; replays: [string, Stored][] }>(this.key);
    if (!s) return false;
    if (s.format !== STATE_FORMAT) throw new Error(`${this.key}: state format ${String(s.format)} is not one this workbench reads`);
    this.parts.issuer.restore(s.issuer);
    this.parts.memory.restore(s.memory);
    this.parts.transport.restoreReplays(s.replays ?? []);
    return true;
  }

  /** A change happened: save soon (changes in the next moment are saved together). */
  changed(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.save();
    }, SAVE_AFTER_MS);
  }

  /** Saves now (after any save already running). */
  save(): Promise<void> {
    this.saving = this.saving
      .then(() => this.redis.setJson(this.key, { format: STATE_FORMAT, issuer: this.parts.issuer.snapshot(), memory: this.parts.memory.snapshot(), replays: this.parts.transport.replaySnapshot() }, STATE_TTL_SECONDS))
      .catch((e) => console.error(`[workbench] could not keep the state in Redis: ${(e as Error).message}`));
    return this.saving;
  }

  /** On close: a pending save is written now. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    await this.save();
  }
}
