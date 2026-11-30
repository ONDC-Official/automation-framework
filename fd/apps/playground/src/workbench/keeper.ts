/**
 * Keeps the FD workbench's own state across a restart, in the shared Redis the website uses.
 *
 * The website's records (sessions, transactions, expectations, flow status) are in Redis already.
 * What the FD workbench holds besides them is kept here: what its issuer holds (applications,
 * quotes, consents, deposits, grievances, servicing requests: so a flow, or a deposit read weeks
 * after booking, survives a restart), what its engine remembers per transaction, and the edge's
 * replay store (so a message replayed after a restart still gets its original answer).
 *
 *   key      FD_WORKBENCH_STATE::<the workbench issuer's subscriber_id>, one JSON value (format 1)
 *   written  shortly after each recorded message (batched), and on close
 *   expiry   30 days, renewed on every write: long journeys keep their objects, nothing stays forever
 *
 * One value for the whole workbench suits one FD workbench instance. Several instances would need
 * per-object keys and a lock (ADR 0001); the snapshot/restore boundary stays the same.
 */
import type { FdEdge, Stored } from "@ondc-fd/fd-edge";
import type { JsonObject } from "@ondc-fd/fd-edge";
import type { IssuerModel } from "@ondc-fd/fd-simulator";
import type { WorkbenchEngine } from "./engine.ts";
import type { RedisClient } from "./redis.ts";

export const STATE_TTL_SECONDS = 30 * 24 * 3600;
const SAVE_AFTER_MS = 200;

export class StateKeeper {
  private readonly redis: RedisClient;
  private readonly key: string;
  private readonly parts: { issuer: IssuerModel; engine: WorkbenchEngine; edge: FdEdge };
  private timer: NodeJS.Timeout | undefined;
  private saving: Promise<void> = Promise.resolve();

  constructor(redis: RedisClient, workbenchId: string, parts: { issuer: IssuerModel; engine: WorkbenchEngine; edge: FdEdge }) {
    this.redis = redis;
    this.key = `FD_WORKBENCH_STATE::${workbenchId}`;
    this.parts = parts;
  }

  /** Reads back what was kept. Returns whether there was anything; a state it cannot read is reported and left alone. */
  async restore(): Promise<boolean> {
    const s = await this.redis.getJson<{ format: number; issuer: JsonObject; engine: JsonObject; replays: [string, Stored][] }>(this.key);
    if (!s) return false;
    if (s.format !== 1) throw new Error(`${this.key}: state format ${String(s.format)} is not one this workbench reads`);
    this.parts.issuer.restore(s.issuer);
    this.parts.engine.restore(s.engine);
    this.parts.edge.restoreReplays(s.replays ?? []);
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
      .then(() => this.redis.setJson(this.key, { format: 1, issuer: this.parts.issuer.snapshot(), engine: this.parts.engine.snapshot(), replays: this.parts.edge.replaySnapshot() }, STATE_TTL_SECONDS))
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
