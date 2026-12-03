/**
 * What the FD workbench remembers about website sessions beyond the records in Redis: which
 * session a subscriber URL belongs to, which transaction each participant is in, which flow an
 * application or deposit belongs to, what the workbench's investor app has learnt in each flow,
 * the steps it last sent, and scenario set-ups already done. Kept across a restart by
 * state-snapshot.ts; transactions idle for MAX_IDLE_MS are forgotten.
 *
 * Shared by the recorder (fd-api-service) and the flow processor (fd-mock-service).
 */
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { InvestorAppMemory } from "../flows/investor-app-memory.ts";
import { newInvestorAppMemory } from "../flows/investor-app-memory.ts";

/** How long a transaction's records are kept once it goes quiet: the life of the workbench's state in Redis (state/state-snapshot.ts). */
export const MAX_IDLE_MS = 30 * 24 * 3600 * 1000;

/** The snapshot's shape. */
export const MEMORY_FORMAT = 1;

export class WorkbenchMemory {
  /** subscriberUrl → its session, for sessions the workbench has seen. Most recently active last. */
  readonly sessions = new Map<string, { sessionId: string; npType: "BAP" | "BPP" }>();
  /** signer subscriber_id → subscriberUrl (GETs carry no context). */
  readonly urlOfSigner = new Map<string, string>();
  /** subscriberUrl → the transaction it is in now (for messages without a context). */
  readonly current = new Map<string, string>();
  /** `<applicationId or depositId>::<subscriberUrl>` → transaction (webhooks carry their own transaction_id). */
  readonly txOfObject = new Map<string, { sub: string; tx: string }>();
  /** transaction → what the workbench's investor app has learnt in that flow. */
  readonly investorApps = new Map<string, InvestorAppMemory>();
  /** `<transaction>::<subscriberUrl>` → the workbench step it last sent, so a step that did not move the flow is not re-sent on its own. */
  readonly lastSent = new Map<string, string>();
  /** Scenario set-ups already done (transaction|step). */
  readonly prepared = new Set<string>();
  /** transaction → when it last saw a message or a step; a transaction idle for MAX_IDLE_MS is forgotten. */
  readonly touched = new Map<string, number>();

  private readonly clock: (() => number) | undefined;

  /** @param now the clock for idle transactions (tests). */
  constructor(now?: () => number) {
    this.clock = now;
  }

  now(): number {
    return this.clock ? this.clock() : Date.now();
  }

  touch(tx: string): void {
    this.touched.set(tx, this.now());
  }

  /** What the workbench's investor app has learnt in transaction `tx` (started empty). */
  investorAppOf(tx: string): InvestorAppMemory {
    let c = this.investorApps.get(tx);
    if (!c) this.investorApps.set(tx, (c = newInvestorAppMemory()));
    return c;
  }

  /**
   * Forgets what is held for transactions idle longer than MAX_IDLE_MS, the same 30 days the
   * workbench keeps its state in Redis: what the investor app learnt, the steps it last sent,
   * scenario set-ups, and the links from applications and deposits to the flow.
   */
  prune(): void {
    const cutoff = this.now() - MAX_IDLE_MS;
    for (const [tx, at] of this.touched) {
      if (at >= cutoff) continue;
      this.touched.delete(tx);
      this.investorApps.delete(tx);
      for (const k of [...this.lastSent.keys()]) if (k.startsWith(`${tx}::`)) this.lastSent.delete(k);
      for (const k of [...this.prepared]) if (k.startsWith(`${tx}|`)) this.prepared.delete(k);
      for (const [k, v] of [...this.txOfObject]) if (v.tx === tx) this.txOfObject.delete(k);
      for (const [k, v] of [...this.current]) if (v === tx) this.current.delete(k);
    }
  }

  /** Everything held, as plain JSON (MEMORY_FORMAT), for state-snapshot.ts. */
  snapshot(): JsonObject {
    this.prune();
    return structuredClone({
      format: MEMORY_FORMAT,
      sessions: [...this.sessions],
      urlOfSigner: [...this.urlOfSigner],
      current: [...this.current],
      txOfObject: [...this.txOfObject],
      investorApps: [...this.investorApps],
      lastSent: [...this.lastSent],
      prepared: [...this.prepared],
      touched: [...this.touched],
    }) as unknown as JsonObject;
  }

  /** Restores what `snapshot()` wrote, replacing what is held. Refuses a format it does not know. */
  restore(s: JsonObject): void {
    if (s["format"] !== MEMORY_FORMAT) throw new Error(`workbench memory format ${String(s["format"])} is not one this workbench reads`);
    const fill = <V>(m: Map<string, V>, list: unknown) => {
      m.clear();
      for (const [k, v] of (list as [string, V][] | undefined) ?? []) m.set(k, structuredClone(v));
    };
    fill(this.sessions, s["sessions"]);
    fill(this.urlOfSigner, s["urlOfSigner"]);
    fill(this.current, s["current"]);
    fill(this.txOfObject, s["txOfObject"]);
    fill(this.investorApps, s["investorApps"]);
    fill(this.lastSent, s["lastSent"]);
    this.prepared.clear();
    for (const k of (s["prepared"] as string[] | undefined) ?? []) this.prepared.add(k);
    fill(this.touched, s["touched"]);
    // A transaction with no idle time recorded counts as touched now, so it is not pruned at once.
    const at = this.now();
    for (const tx of [...this.investorApps.keys(), ...[...this.txOfObject.values()].map((v) => v.tx), ...this.current.values()]) if (!this.touched.has(tx)) this.touched.set(tx, at);
  }
}
