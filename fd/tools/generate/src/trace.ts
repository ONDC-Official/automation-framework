import type { ErrorCatalogue } from "@ondc-fd/fd-errors";
import type { RouteTable } from "@ondc-fd/fd-routes";
import { GenerateError } from "./errors-util.ts";

export const TRACEABILITY_FORMAT = "fd-traceability/1";

export type TraceKind = "action" | "error" | "requirement" | "principle" | "useCase" | "scenario";

export interface TraceItem {
  /** `<kind>:<key>`, the token a test cites with `@covers`. */
  id: string;
  kind: TraceKind;
  title: string;
  /** Requirements: the earliest phase the PRD names; actions: `x-fd-phase`. */
  phase: string | null;
  source: "spec" | "workbench" | "prd" | "docs";
  /** The actions whose `x-fd-requirements` / `x-fd-use-cases` cite this item. */
  citedBy: string[];
}

export interface Traceability {
  format: typeof TRACEABILITY_FORMAT;
  spec: { version: string; sha256: string };
  /** SHA-256 of the upstream fixtures the PRD and scenario items come from. */
  upstream: { [file: string]: string };
  counts: { [kind: string]: number };
  items: TraceItem[];
}

export interface PrdFixture {
  requirements: { [id: string]: { phase: string | null; phaseText: string | null; text: string } };
  principles: { [id: string]: { text: string } };
  useCases: { [id: string]: { title: string; actor: string } };
}
export interface ScenarioFixture {
  number: number;
  section: string;
  text: string;
}

const natural = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

export function buildTraceability(
  routes: RouteTable,
  errors: ErrorCatalogue,
  prd: PrdFixture,
  scenarios: ScenarioFixture[],
  upstream: { [file: string]: string },
): Traceability {
  const citing = (pick: (r: RouteTable["routes"][number]) => string[]) => {
    const m = new Map<string, string[]>();
    for (const r of routes.routes) for (const id of pick(r)) m.set(id, [...(m.get(id) ?? []), r.action]);
    return m;
  };
  const reqCites = citing((r) => r.requirements);
  const ucCites = citing((r) => r.useCases);

  for (const id of reqCites.keys()) {
    if (!prd.requirements[id] && !prd.principles[id]) throw new GenerateError(`the spec cites ${id}, which the PRD does not define`);
  }
  for (const id of ucCites.keys()) {
    if (!prd.useCases[id]) throw new GenerateError(`the spec cites ${id}, which the PRD does not define`);
  }

  const items: TraceItem[] = [
    ...routes.routes.map((r) => ({
      id: `action:${r.action}`,
      kind: "action" as const,
      title: `${r.method} ${r.path} (${r.kind}, ${r.mode}, ${r.sender} → ${r.receiver})`,
      phase: r.phase,
      source: "spec" as const,
      citedBy: [],
    })),
    ...errors.codes.map((c) => ({
      id: `error:${c.code}`,
      kind: "error" as const,
      title: `${c.class} ${c.name}${c.reason === null ? " (transport)" : ""}`,
      phase: null,
      source: c.source,
      citedBy: [],
    })),
    ...Object.entries(prd.requirements)
      .sort(([a], [b]) => natural(a, b))
      .map(([id, r]) => ({
        id: `requirement:${id}`,
        kind: "requirement" as const,
        title: r.text,
        phase: r.phase,
        source: "prd" as const,
        citedBy: reqCites.get(id) ?? [],
      })),
    ...Object.entries(prd.principles)
      .sort(([a], [b]) => natural(a, b))
      .map(([id, p]) => ({
        id: `principle:${id}`,
        kind: "principle" as const,
        title: p.text,
        phase: null,
        source: "prd" as const,
        citedBy: reqCites.get(id) ?? [],
      })),
    ...Object.entries(prd.useCases)
      .sort(([a], [b]) => natural(a, b))
      .map(([id, u]) => ({
        id: `useCase:${id}`,
        kind: "useCase" as const,
        title: `${u.title} (${u.actor})`,
        phase: null,
        source: "prd" as const,
        citedBy: ucCites.get(id) ?? [],
      })),
    ...scenarios.map((s) => ({
      id: `scenario:${s.number}`,
      kind: "scenario" as const,
      title: `${s.section}: ${s.text}`,
      phase: null,
      source: "docs" as const,
      citedBy: [],
    })),
  ];
  const counts: { [kind: string]: number } = {};
  for (const i of items) counts[i.kind] = (counts[i.kind] ?? 0) + 1;
  return { format: TRACEABILITY_FORMAT, spec: routes.spec, upstream, counts, items };
}
