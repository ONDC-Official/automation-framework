/**
 * Runs work one item at a time per key, in the order it was queued. The workbench records every
 * message under "record" and moves each flow under "flow:<transaction>", so a record always lands
 * before the flow it belongs to moves on, and two messages of one flow never move it at once.
 */
export class SerialQueue {
  private readonly queue = new Map<string, Promise<unknown>>();

  /** Runs `fn` after everything queued under `key`. */
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queue.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    this.queue.set(key, run.catch(() => undefined));
    return run;
  }
}
