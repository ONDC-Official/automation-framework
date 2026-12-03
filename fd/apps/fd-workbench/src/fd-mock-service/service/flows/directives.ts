/**
 * The flows' directives: what a step does differently from the action as the journey sends it
 * (fd/spec/flows, `scenario`). Everything about the directive vocabulary is in this file: its type,
 * how its strings are read, which action each one is played on, and what the workbench sets up for
 * it. Who acts on a directive: the builders (builders/) send it, the checks (checks/) judge it.
 *
 * The FD build keeps each step's directive as its `mock.defaultPayload.fdScenario`, and the FD
 * workbench reads them from the build in automation-db, as the mock service reads a domain's mock
 * config. The test participant reads the same build made from fd/spec. The config service's flows
 * (what the website puts in a session) carry no directives, so they are joined to the flows here
 * by flow id and step id (`withDirectives`).
 *
 * Adding a directive: its member in `FdScenario`; the FD build's list of allowed keys
 * (tools/fd-build/src/build.ts, DIRECTIVES); `PLAYED_ON` if it is meant for one action; then the
 * builder or check that acts on it, and a row in fd/spec/README.md "Directives".
 */
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { FlowConfig } from "../../types/flow-types.ts";
import { callbackOf } from "../../types/flow-types.ts";
import { isObj } from "../../../utils/json.ts";

/** One step's directive (fd/spec/README.md, "Directives"). */
export interface FdScenario {
  /** Send the step's request again, the same message_id and bytes (scenario 35). */
  retry?: boolean;
  /** Confirm at the application's previous version (→ FD-PROTOCOL-0011). */
  staleVersion?: boolean;
  /** Confirm with the replaced quote's digest (→ FD-PRODUCT-0011). */
  wrongDigest?: boolean;
  /** `$.path=<json>` edits to the step's message before it is signed. */
  mutate?: string[];
  /** The refusal code this step's request (or callback) must get. */
  expectError?: string;
  /** Deliver the issuer's webhook this many times, concurrently, byte for byte. */
  deliveries?: number;
  /** The callback arrives late, after a newer snapshot (scenario 38). */
  staleSnapshot?: boolean;
  /** Declared checks on the participant's message: `$.path = <json>`, `$.path present`, `$.path absent`. */
  expect?: string[];
  /** The message's terms hash to the quote's termsDigest (the quote's own, and any quoteDigest it echoes). */
  termsMatchQuote?: boolean;
  userInputs?: { requote?: boolean; isCorrection?: boolean; state?: string; refundState?: string; purpose?: string };
}

/** flowId → step id (`<action>_<n>`) → its directive. */
export type Directives = Record<string, Record<string, FdScenario>>;

// ── Reading directives from a build ──

/**
 * The directives of a build's flows: automation-db's `flows` (each `{ flowId, config }`) or the
 * build's own `x-flows` (each `{ id, config }`).
 */
export function directivesOf(flows: unknown[]): Directives {
  const out: Directives = {};
  for (const f of flows) {
    if (!isObj(f) || !isObj(f["config"])) continue;
    const config = f["config"];
    const meta = isObj(config["meta"]) ? config["meta"] : {};
    const flowId = String(meta["flowId"] ?? f["flowId"] ?? f["id"] ?? "");
    if (!flowId) continue;
    const steps = Array.isArray(config["steps"]) ? config["steps"] : [];
    for (const s of steps) {
      if (!isObj(s) || typeof s["action_id"] !== "string") continue;
      const mock = isObj(s["mock"]) ? s["mock"] : {};
      const payload = isObj(mock["defaultPayload"]) ? mock["defaultPayload"] : {};
      if (!isObj(payload["fdScenario"])) continue;
      (out[flowId] ??= {})[s["action_id"]] = structuredClone(payload["fdScenario"]) as FdScenario;
    }
  }
  return out;
}

/** The flows with each step's directive, from `directives` (a step without one is left as it is). */
export function withDirectives(flows: FlowConfig[], directives: Directives): FlowConfig[] {
  return flows.map((f) => withFlowDirectives(f, directives));
}

export function withFlowDirectives(flow: FlowConfig, directives: Directives): FlowConfig {
  const d = directives[flow.id];
  if (!d) return flow;
  const join = (s: FlowConfig["sequence"][number]) => (d[s.key] ? { ...s, scenario: d[s.key] } : s);
  return { ...flow, sequence: flow.sequence.map(join), ...(flow.extraSequence ? { extraSequence: flow.extraSequence.map(join) } : {}) };
}

/** FD's build in automation-db: `GET /protocol-specs/specs/<domain>/<version>?include=flows`. */
export async function loadDirectives(db: { url: string; apiKey?: string }, domain: string, version: string): Promise<Directives> {
  const url = `${db.url.replace(/\/+$/, "")}/protocol-specs/specs/${encodeURIComponent(domain)}/${encodeURIComponent(version)}?include=flows`;
  const r = await fetch(url, { headers: db.apiKey ? { "x-api-key": db.apiKey } : {} });
  if (!r.ok) throw new Error(`automation-db has no ${domain} ${version} build (${url}: HTTP ${r.status})`);
  const body = (await r.json()) as { flows?: unknown };
  const flows = Array.isArray(body.flows) ? body.flows : isObj(body.flows) ? Object.values(body.flows) : [];
  return directivesOf(flows);
}

// ── Where each directive is played ──

/** Directives meant for one action: anywhere else, the flow is refused (it would ask silently for something that does not happen). */
const PLAYED_ON: { name: string; on: string; used: (d: FdScenario) => unknown }[] = [
  { name: "staleSnapshot", on: "on_kyc_initiate", used: (d) => d.staleSnapshot },
  { name: "staleVersion", on: "application_confirm", used: (d) => d.staleVersion },
  { name: "wrongDigest", on: "application_confirm", used: (d) => d.wrongDigest },
  { name: "requote", on: "quote_request", used: (d) => d.userInputs?.requote },
  { name: "isCorrection", on: "party_submit", used: (d) => d.userInputs?.isCorrection },
  { name: "purpose", on: "consent_withdraw", used: (d) => d.userInputs?.purpose },
];

/** Directives a flow uses that the workbench cannot play (each a reason). */
export function unplayable(flow: FlowConfig): string[] {
  const out: string[] = [];
  for (const s of flow.sequence) {
    const d = s.scenario;
    if (!d) continue;
    const at = `${flow.id} ${s.key}`;
    for (const p of PLAYED_ON) if (p.used(d) && s.type !== p.on) out.push(`${at}: ${p.name} is played on ${p.on} only`);
    for (const m of d.mutate ?? []) if (!parseMutation(m)) out.push(`${at}: cannot read the mutation ${m}`);
    for (const x of d.expect ?? []) if (!parseExpectation(x)) out.push(`${at}: cannot read the check ${x}`);
  }
  return out;
}

// ── What the workbench's issuer sets up ──

/**
 * What the workbench's issuer does before a participant's request so that the request's callback
 * carries the error its flow expects (`expectError` on the callback). Codes not listed here come from
 * the request itself (a mutation, a stale version, a replaced quote) and need nothing set up.
 */
const ERROR_SET_UP: Record<string, "expireQuote"> = {
  "FD-PRODUCT-0007": "expireQuote", // QUOTE_EXPIRED (scenario 6): the quote expires first
};

/** The set-up before the participant's step `stepKey`, if the callback answering it expects one. */
export function setUpBefore(flow: FlowConfig, stepKey: string): "expireQuote" | undefined {
  const code = callbackOf(flow, flow.sequence.find((s) => s.key === stepKey))?.scenario?.expectError;
  return code ? ERROR_SET_UP[code] : undefined;
}

/** How long the issuer holds a callback that must arrive late with the older snapshot (`staleSnapshot`). */
const STALE_SNAPSHOT_HOLD_MS = 3000;

/** How the workbench's issuer runs a flow's transaction (P-14), from the flow's directives. */
export function issuerScript(flow: FlowConfig): { holdKycCallbackMs?: number } {
  // Scenario 38: on_kyc_status (newer) overtakes on_kyc_initiate (older snapshot).
  return flow.sequence.some((s) => s.type === "on_kyc_initiate" && s.scenario?.staleSnapshot) ? { holdKycCallbackMs: STALE_SNAPSHOT_HOLD_MS } : {};
}

// ── Reading a directive's strings ──

/** A declared check: `$.path = <json>`, `$.path present`, `$.path absent`. */
export function parseExpectation(x: string): { path: string; op: "=" | "present" | "absent"; value?: unknown } | undefined {
  const m = x.match(/^(\$[^\s=]*)\s*(?:=\s*(.+)|(present|absent))$/);
  if (!m) return undefined;
  if (m[3]) return { path: m[1]!, op: m[3] as "present" | "absent" };
  try {
    return { path: m[1]!, op: "=", value: JSON.parse(m[2]!) };
  } catch {
    return undefined;
  }
}

/** `$.a.b[0].c=<JSON value>` → the path's keys and the value. */
export function parseMutation(m: string): { path: (string | number)[]; value: unknown } | undefined {
  const eq = m.indexOf("=");
  if (!m.startsWith("$") || eq < 0) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(m.slice(eq + 1));
  } catch {
    return undefined;
  }
  const path: (string | number)[] = [];
  const re = /\.([A-Za-z_][\w-]*)|\[(\d+)\]/g;
  const expr = m.slice(1, eq);
  let at = 0;
  for (let x = re.exec(expr); x; x = re.exec(expr)) {
    if (x.index !== at) return undefined;
    path.push(x[1] !== undefined ? x[1] : Number(x[2]));
    at = re.lastIndex;
  }
  return at === expr.length && path.length > 0 ? { path, value } : undefined;
}

/** Applies the flow's mutations (`mutate`) to a message before it is signed. */
export function applyMutations(body: JsonObject, mutations: string[] = []): void {
  for (const m of mutations) {
    const p = parseMutation(m);
    if (!p) throw new Error(`cannot read the mutation ${m}`);
    let node: unknown = body;
    for (const key of p.path.slice(0, -1)) {
      node = (node as Record<string | number, unknown>)?.[key];
      if (node === null || typeof node !== "object") throw new Error(`the mutation ${m} names a path the message does not have`);
    }
    (node as Record<string | number, unknown>)[p.path.at(-1)!] = structuredClone(p.value);
  }
}
