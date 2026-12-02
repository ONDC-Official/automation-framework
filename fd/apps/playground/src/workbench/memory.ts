/**
 * What the workbench engine remembers between messages, beyond Redis's records: which session is at
 * which URL, which transaction an object or URL is in, what the investor app has learnt per flow, the
 * steps last sent, and scenario set-ups. Pruned after MAX_IDLE_MS idle; snapshot and restore keep it
 * across a restart (keeper.ts).
 */
import type { Carry } from "./carry.ts";
import { MAX_IDLE_MS } from "./constants.ts";
import type { JsonObject } from "@ondc-fd/fd-edge";

export class EngineMemory {
  private readonly o: { now?: () => number };
  constructor(o: { now?: () => number }) {
    this.o = o;
  }

  /** subscriberUrl → its session, for sessions this engine has seen. */
  readonly sessions = new Map<string, { sessionId: string; npType: "BAP" | "BPP" }>();

  /** signer subscriber_id → subscriberUrl (GETs carry no context). */
  readonly urlOfSigner = new Map<string, string>();

  /** subscriberUrl → the transaction it is in now (for messages without a context). */
  readonly current = new Map<string, string>();

  /** `<applicationId or depositId>::<subscriberUrl>` → transaction (webhooks carry their own transaction_id). */
  readonly txOfObject = new Map<string, { sub: string; tx: string }>();

  /** transaction → what the workbench's investor app has learnt in that flow. */
  readonly carry = new Map<string, Carry>();

  /** `<transaction>::<subscriberUrl>` → the workbench step it last sent, so a step that did not move the flow is not re-sent on its own. */
  readonly lastSent = new Map<string, string>();

  /**
   * Testing mode: `<flowId>|<investor-app session's subscriberUrl>` → an issuer session's flow started
   * before the investor-app session listens for it. Its investor app sends once that session starts the flow.
   */
  readonly waiting = new Map<string, { sessionId: string; tx: string; sub: string }>();

  /** Scenario set-ups already done (transaction|step). */
  readonly prepared = new Set<string>();

  /** transaction → when it last saw a message or a step; a transaction idle for MAX_IDLE_MS is forgotten. */
  readonly touched = new Map<string, number>();

  /** What the engine remembers beyond Redis's records, as plain JSON (format 2), kept across a restart. */
  snapshot(): JsonObject {
    this.prune();
    return structuredClone({
      format: 2,
      sessions: [...this.sessions],
      urlOfSigner: [...this.urlOfSigner],
      current: [...this.current],
      txOfObject: [...this.txOfObject],
      carry: [...this.carry],
      lastSent: [...this.lastSent],
      prepared: [...this.prepared],
      touched: [...this.touched],
    }) as unknown as JsonObject;
  }

  now(): number {
    return this.o.now ? this.o.now() : Date.now();
  }

  touch(tx: string): void {
    this.touched.set(tx, this.now());
  }

  /**
   * Forgets what the engine holds for transactions idle longer than MAX_IDLE_MS, the same 30 days
   * the workbench keeps its state in Redis: what the investor app learnt, the steps it last sent,
   * scenario set-ups, and the links from applications and deposits to the flow.
   */
  prune(): void {
    const cutoff = this.now() - MAX_IDLE_MS;
    for (const [tx, at] of this.touched) {
      if (at >= cutoff) continue;
      this.touched.delete(tx);
      this.carry.delete(tx);
      for (const k of [...this.lastSent.keys()]) if (k.startsWith(`${tx}::`)) this.lastSent.delete(k);
      for (const k of [...this.prepared]) if (k.startsWith(`${tx}|`)) this.prepared.delete(k);
      for (const [k, v] of [...this.txOfObject]) if (v.tx === tx) this.txOfObject.delete(k);
      for (const [k, v] of [...this.current]) if (v === tx) this.current.delete(k);
    }
  }

  /**
   * Restores what `snapshot()` wrote. Refuses a format it does not know. Format 1 kept objects and
   * last-sent steps per transaction only; format 2 per transaction and session (testing mode runs
   * two sessions on one transaction): format 1's objects are re-keyed, its last-sent steps dropped.
   */
  restore(s: JsonObject): void {
    if (s["format"] !== 1 && s["format"] !== 2) throw new Error(`engine state format ${String(s["format"])} is not one this workbench reads`);
    const fill = <V>(m: Map<string, V>, list: unknown) => {
      m.clear();
      for (const [k, v] of (list as [string, V][] | undefined) ?? []) m.set(k, structuredClone(v));
    };
    fill(this.sessions, s["sessions"]);
    fill(this.urlOfSigner, s["urlOfSigner"]);
    fill(this.current, s["current"]);
    const v1 = s["format"] === 1;
    const objects = (s["txOfObject"] as [string, { sub: string; tx: string }][] | undefined) ?? [];
    fill(this.txOfObject, v1 ? objects.map(([id, v]) => [`${id}::${v.sub}`, v]) : objects);
    fill(this.carry, s["carry"]);
    fill(this.lastSent, v1 ? [] : s["lastSent"]);
    this.prepared.clear();
    for (const k of (s["prepared"] as string[] | undefined) ?? []) this.prepared.add(k);
    // A snapshot from before idle times were kept: its transactions count as touched now.
    fill(this.touched, s["touched"]);
    const at = this.now();
    for (const tx of [...this.carry.keys(), ...[...this.txOfObject.values()].map((v) => v.tx), ...this.current.values()]) if (!this.touched.has(tx)) this.touched.set(tx, at);
  }
}
