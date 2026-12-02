/**
 * FD's flows as the engine plays them: the session's flow (from the config service, like any
 * domain's) joined to each step's directive, read from FD's build in automation-db and cached.
 */
import type { Directives } from "./directives.ts";
import { loadDirectives, unplayable, withFlowDirectives } from "./directives.ts";
import type { EngineOptions, SessionCache } from "./engine.ts";
import { DIRECTIVES_TTL_MS } from "./constants.ts";
import { HttpError } from "./errors.ts";
import type { FlowConfig as Flow } from "./flow.ts";

export class FlowSource {
  private readonly o: Pick<EngineOptions, "directives" | "db">;
  constructor(o: Pick<EngineOptions, "directives" | "db">) {
    this.o = o;
  }

  directivesCache?: { at: number; value: Promise<Directives> };

  /** FD's directives, from the build in automation-db (as the mock service reads a domain's mock config). */
  directives(domain: string, version: string): Promise<Directives> {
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
