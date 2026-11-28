import type { RegistryRecord } from "./types.ts";
import { request } from "./http.ts";

export interface Registry {
  /** The record for this subscriber and key, or undefined when the Registry does not know it. */
  lookup(subscriberId: string, uniqueKeyId?: string): Promise<RegistryRecord | undefined>;
}

/** An in-process registry: the playground's own records, and anything registered at run time. */
export class MemoryRegistry implements Registry {
  private readonly records = new Map<string, RegistryRecord>();

  put(record: RegistryRecord): void {
    this.records.set(`${record.subscriber_id}|${record.ukId}`, record);
  }

  remove(subscriberId: string): void {
    for (const k of [...this.records.keys()]) if (k.startsWith(`${subscriberId}|`)) this.records.delete(k);
  }

  all(): RegistryRecord[] {
    return [...this.records.values()];
  }

  async lookup(subscriberId: string, uniqueKeyId?: string): Promise<RegistryRecord | undefined> {
    if (uniqueKeyId !== undefined) return this.records.get(`${subscriberId}|${uniqueKeyId}`);
    return [...this.records.values()].find((r) => r.subscriber_id === subscriberId);
  }
}

/**
 * A Registry over HTTP: `POST <url>` with `{subscriber_id, ukId}`, answered with an array of
 * records, as the ONDC Registry and the workbench's in-house registry answer `/lookup`.
 * Results are cached for `ttlMs`; a miss is not cached, so a newly registered key is seen.
 */
export class HttpRegistry implements Registry {
  private readonly cache = new Map<string, { at: number; record: RegistryRecord }>();
  private readonly url: string;
  private readonly ttlMs: number;
  private readonly insecureTls: boolean;

  constructor(url: string, opts: { ttlMs?: number; insecureTls?: boolean } = {}) {
    this.url = url;
    this.ttlMs = opts.ttlMs ?? 5 * 60_000;
    this.insecureTls = opts.insecureTls ?? false;
  }

  async lookup(subscriberId: string, uniqueKeyId?: string): Promise<RegistryRecord | undefined> {
    const key = `${subscriberId}|${uniqueKeyId ?? "*"}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.record;
    const body = JSON.stringify(uniqueKeyId === undefined ? { subscriber_id: subscriberId } : { subscriber_id: subscriberId, ukId: uniqueKeyId });
    const res = await request({ method: "POST", url: this.url, headers: { "content-type": "application/json" }, body, insecureTls: this.insecureTls, timeoutMs: 5000 });
    if (res.status !== 200) return undefined;
    let list: unknown;
    try {
      list = JSON.parse(res.body);
    } catch {
      return undefined;
    }
    if (!Array.isArray(list)) return undefined;
    const record = (list as RegistryRecord[]).find(
      (r) => r && r.subscriber_id === subscriberId && (uniqueKeyId === undefined || r.ukId === uniqueKeyId) && typeof r.signing_public_key === "string",
    );
    if (record) this.cache.set(key, { at: Date.now(), record });
    return record;
  }
}
