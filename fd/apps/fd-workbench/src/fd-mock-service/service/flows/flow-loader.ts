/**
 * A session's flow, ready to play: the flow from the session (the FD build's, served by the config
 * service as for any domain) with each step's directive from FD's build in automation-db, as the
 * mock service reads a domain's mock config. Used by the flow processor, the recorder and the report.
 */
import { HttpError } from "../../errors/custom-errors.ts";
import type { FlowConfig as Flow } from "../../types/flow-types.ts";
import type { SessionCache } from "../cache/workbench-cache.ts";
import type { Directives } from "./directives.ts";
import { loadDirectives, unplayable, withFlowDirectives } from "./directives.ts";

/** How long the directives read from automation-db are used before they are read again (a new `fd:load`). */
const DIRECTIVES_TTL_MS = 60 * 1000;

export interface FlowLoaderOptions {
  /** automation-db, where FD's build (and so its directives) is kept. */
  db?: { url: string; apiKey?: string };
  /** The flows' directives, fixed (tests). Otherwise read from FD's build in automation-db (`db`). */
  directives?: Directives;
}

export class FlowLoader {
  private readonly o: FlowLoaderOptions;
  private directivesCache?: { at: number; value: Promise<Directives> };

  constructor(o: FlowLoaderOptions) {
    this.o = o;
  }

  /** FD's directives, from the build in automation-db (as the mock service reads a domain's mock config). */
  private directives(domain: string, version: string): Promise<Directives> {
    if (this.o.directives) return Promise.resolve(this.o.directives);
    const db = this.o.db;
    if (!db) return Promise.reject(new HttpError(500, "the FD workbench has no automation-db (FD_WORKBENCH_DB) to read FD's flows from"));
    const c = this.directivesCache;
    if (c && Date.now() - c.at < DIRECTIVES_TTL_MS) return c.value;
    const value = loadDirectives(db, domain, version);
    this.directivesCache = { at: Date.now(), value };
    value.catch(() => (this.directivesCache = undefined));
    return value;
  }

  /** The session's flow `flowId` with each step's directive from FD's build. */
  async flowOf(s: SessionCache, flowId: string): Promise<Flow | undefined> {
    const f = s.flowConfigs?.[flowId];
    if (!f) return undefined;
    let d: Directives;
    try {
      d = await this.directives(s.domain, s.version);
    } catch (e) {
      throw e instanceof HttpError ? e : new HttpError(500, (e as Error).message);
    }
    const flow = withFlowDirectives(f, d);
    const problems = unplayable(flow);
    if (problems.length) throw new HttpError(500, `the FD workbench cannot play ${flowId}: ${problems.join("; ")}`);
    return flow;
  }
}
