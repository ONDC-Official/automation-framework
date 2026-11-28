import type { Route } from "./format.ts";

export interface RouteMatch {
  route: Route;
  params: Record<string, string>;
}

type Segment = { literal: string } | { param: string };

function segmentsOf(template: string): Segment[] {
  return template
    .split("/")
    .slice(1)
    .map((s) => {
      const m = /^\{([^}]+)\}$/.exec(s);
      return m ? { param: m[1]! } : { literal: s };
    });
}

/**
 * True when some concrete path matches both templates. Parameters match any one non-empty
 * segment, literals only themselves.
 */
export function templatesOverlap(a: string, b: string): boolean {
  const sa = segmentsOf(a);
  const sb = segmentsOf(b);
  if (sa.length !== sb.length) return false;
  return sa.every((x, i) => {
    const y = sb[i]!;
    return "param" in x || "param" in y || x.literal === y.literal;
  });
}

/**
 * Matches method + concrete path to a route. The table is checked at generation time to have
 * no two routes of one method and receiver that overlap, so at most one route can match and no
 * precedence rule is needed.
 */
export class RouteMatcher {
  private readonly compiled: { route: Route; segments: Segment[] }[];

  constructor(routes: Route[]) {
    this.compiled = routes.map((route) => ({ route, segments: segmentsOf(route.path) }));
  }

  /**
   * @param receiver the role the request is being received as; paths of other receivers are ignored.
   * @param path the request path after the base URI, without query string, percent-encoded as on the wire.
   */
  match(method: string, path: string, receiver?: Route["receiver"]): RouteMatch | undefined {
    if (!path.startsWith("/")) return undefined;
    const parts = path.split("/").slice(1);
    const upper = method.toUpperCase();
    for (const { route, segments } of this.compiled) {
      if (route.method !== upper || segments.length !== parts.length) continue;
      if (receiver !== undefined && route.receiver !== receiver) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i]!;
        const part = parts[i]!;
        if ("literal" in seg) {
          if (seg.literal !== part) {
            ok = false;
            break;
          }
        } else {
          if (part === "") {
            ok = false;
            break;
          }
          let decoded: string;
          try {
            decoded = decodeURIComponent(part);
          } catch {
            ok = false;
            break;
          }
          params[seg.param] = decoded;
        }
      }
      if (ok) return { route, params };
    }
    return undefined;
  }

  byAction(action: string): Route | undefined {
    return this.compiled.find((c) => c.route.action === action)?.route;
  }
}

/** Fills a path template; each value is percent-encoded as one segment. */
export function buildPath(template: string, params: Record<string, string>): string {
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const v = params[name];
    if (v === undefined || v === "") throw new Error(`buildPath: no value for {${name}} in ${template}`);
    return encodeURIComponent(v);
  });
}
