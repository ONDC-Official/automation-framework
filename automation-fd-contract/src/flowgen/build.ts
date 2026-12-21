/**
 * Rules → flows: each rule that fires gives one or more instances; each instance's skeleton is
 * expanded into blocks and each block's steps resolved against the spec (mode, sender and
 * callback come from the route table, never from the pack).
 */
import type { RouteMode } from "../routes.js";
import { BLOCKS, isRunnerStep } from "./blocks.js";
import { RULES } from "./rules.js";
import { SKELETONS } from "./skeletons.js";
import type { SpecIndex } from "./spec-index.js";
import type { FlowType, Params, Rule, RuleContext, RunnerKind, SchemeFacts, Side } from "./types.js";
import { label } from "./vocab.js";

/** A block's message step with placeholders filled and its route resolved from the spec. */
export interface GeneratedMessageStep {
  kind: "message";
  /** The block the step came from. */
  block: string;
  action: string;
  /** The sender: the block's `side` override, else the spec's caller. */
  side: Side;
  mode: RouteMode;
  /** For an async request, the callback the counterparty answers with. */
  callback: string | null;
  expect: string;
  label?: string;
  raw?: boolean;
  inputs?: Record<string, unknown>;
  scenario?: Record<string, unknown>;
}

/** A block's runner step with placeholders filled. */
export interface GeneratedRunnerStep {
  kind: "runner";
  block: string;
  runner: RunnerKind;
  text: string;
  expect?: string;
}

export type GeneratedStep = GeneratedMessageStep | GeneratedRunnerStep;

/** One flow for the session: a rule instance with its skeleton expanded into steps. */
export interface GeneratedFlow {
  /** Unique in the session, e.g. `S-1/booking/A`. */
  id: string;
  name: string;
  why: string;
  /** The id of the rule that asked for it. */
  rule: string;
  type: FlowType;
  /** The skeleton expanded (the instance's override, else the rule's). */
  skeleton: string;
  /** `Scheme <id>` (with a note for mock schemes) or `Shared · run once`. */
  group: string;
  /** Null for a participant-level flow. */
  schemeId: string | null;
  /** The blocks in order, a block repeated back to back listed once. */
  blocks: string[];
  steps: GeneratedStep[];
  /** The placeholder values it was expanded with. */
  params: Params;
  /** From the rule: features the flow waits on (see runnable.ts). */
  needs: string[];
  /** From the rule: engine scenario numbers exercised. */
  scenarios: number[];
}

/** One line of the generation trace. */
export interface TraceEntry {
  stage: string;
  text: string;
}

export interface BuildResult {
  flows: GeneratedFlow[];
  /** Coverage rows: [scope, field, value, flow id]. */
  coverage: string[][];
  /** Rule id → instances fired. */
  fired: Record<string, number>;
  /** Actions or blocks the pack names that the spec or pack does not have. */
  missing: string[];
}

// `{key}` → the parameter as text; an unknown or null key becomes empty, so optional text drops out.
const fillText = (s: string, p: Params): string => s.replace(/\{(\w+)\}/g, (_m, k: string) => (p[k] == null ? "" : String(p[k])));

/** Fills placeholders in a value; a string that is exactly `{key}` takes the parameter's own type. */
function fillValue(v: unknown, p: Params): unknown {
  if (typeof v === "string") {
    const whole = /^\{(\w+)\}$/.exec(v);
    if (whole && whole[1] !== undefined && p[whole[1]] !== undefined) return p[whole[1]];
    return fillText(v, p);
  }
  if (Array.isArray(v)) return v.map((x) => fillValue(x, p));
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillValue(x, p)]));
  return v;
}

const asRecord = (v: unknown): Record<string, unknown> => v as Record<string, unknown>;

/**
 * A skeleton's steps, nested skeletons inlined. Unknown blocks, skeletons and spec actions go into
 * `missing` and are skipped, so one gap doesn't hide the rest of the flow.
 */
function expandSkeleton(id: string, p: Params, spec: SpecIndex, missing: Set<string>): GeneratedStep[] {
  const out: GeneratedStep[] = [];
  const blockSteps = (bid: string, q: Params): void => {
    const block = BLOCKS[bid];
    if (!block) {
      missing.add(`block ${bid}`);
      return;
    }
    for (const st of block.steps) {
      if (isRunnerStep(st)) {
        const r: GeneratedRunnerStep = { kind: "runner", block: bid, runner: st.runner, text: fillText(st.text, q) };
        if (st.expect !== undefined) r.expect = fillText(st.expect, q);
        out.push(r);
        continue;
      }
      const action = fillText(st.action, q);
      const info = spec.find(action);
      if (!info) {
        missing.add(action);
        continue;
      }
      const m: GeneratedMessageStep = {
        kind: "message",
        block: bid,
        action,
        side: st.side ?? spec.sideOf(action),
        mode: info.route.mode,
        callback: info.route.callback,
        expect: fillText(st.expect, q),
      };
      if (st.label !== undefined) m.label = fillText(st.label, q);
      if (st.raw) m.raw = true;
      if (st.inputs) m.inputs = asRecord(fillValue(st.inputs, q));
      if (st.scenario) m.scenario = asRecord(fillValue(st.scenario, q));
      out.push(m);
    }
  };
  const walk = (sid: string, depth: number): void => {
    const sk = SKELETONS[sid];
    // The depth cap stops a skeleton that (by mistake) includes itself; it is reported as missing.
    if (!sk || depth > 16) {
      missing.add(`skeleton ${sid}`);
      return;
    }
    for (const it of sk.chain) {
      if (typeof it === "string") {
        blockSteps(fillText(it, p), p);
        continue;
      }
      if ("skeleton" in it) {
        if (!it.if || it.if(p)) walk(it.skeleton, depth + 1);
        continue;
      }
      if (it.each !== undefined) {
        const list = p[it.each];
        // Each entry's fields are added to the placeholders for that one block.
        if (Array.isArray(list)) for (const q of list) blockSteps(fillText(it.block, p), { ...p, ...(q as Params) });
        continue;
      }
      if (it.if && !it.if(p)) continue;
      blockSteps(fillText(it.block, p), p);
    }
  };
  walk(id, 0);
  return out;
}

export interface BuildInput {
  /** The issuer is under test. */
  iss: boolean;
  /** Declared action groups. */
  groups: Set<string>;
  /** ParticipantCapabilities as declared. */
  capabilities: Record<string, unknown>;
  /** Schemes the rules run on, from schemeFacts, invalid ones already left out. */
  schemes: SchemeFacts[];
  reserved: Set<string>;
  spec: SpecIndex;
  log: (stage: string, text: string) => void;
  /** Rules to run; all by default. */
  rules?: Rule[];
}

/** Runs every rule over the declaration and expands what fires into flows. */
export function buildFlows(input: BuildInput): BuildResult {
  const { iss, schemes, spec, log } = input;
  const x: RuleContext = {
    iss,
    G: input.groups,
    C: input.capabilities,
    SCH: schemes,
    B: input.groups.has("BOOKING"),
    S0: schemes.find((s) => !s.restricted),
    U: { kyc: new Set(schemes.flatMap((s) => s.kyc)), pay: new Set(schemes.flatMap((s) => s.pay)) },
    reserved: input.reserved,
    log,
    base: (s, o = {}) => {
      // payL labels the payment mode in effect: an override in `o` wins over the scheme's first.
      const pay = typeof o.pay === "string" ? o.pay : (s.pay[0] ?? "");
      return {
        iss,
        scheme: s.id,
        kyc: s.kyc[0],
        pay: s.pay[0],
        vk: s.vk[0],
        nom: true,
        nomMode: s.nomination.modes[0] ?? "SIMULTANEOUS",
        maxNominees: s.nomination.maxNominees,
        vkw: s.vkw,
        amt: "",
        mi: "",
        payx: "",
        forcer: iss ? "your sandbox forces it" : "the mock issuer forces it",
        ...o,
        payL: label(pay),
      };
    },
    carriers: (schema) => spec.carriers(schema),
    groupOf: (action) => spec.groupOf(action),
  };

  const flows: GeneratedFlow[] = [];
  const coverage: string[][] = [];
  const fired: Record<string, number> = {};
  const missing = new Set<string>();
  const ids = new Set<string>();
  for (const r of input.rules ?? RULES) {
    const targets: (SchemeFacts | null)[] = r.level === "participant" ? [null] : schemes;
    // A participant-level rule ignores its scheme argument; it reads x.S0 or x.SCH itself.
    const insts = targets.flatMap((s) => r.run(x, s ?? (x.S0 as SchemeFacts)).map((inst) => [s, inst] as const));
    fired[r.id] = insts.length;
    if (insts.length) log("rule", `${r.id} fired ${insts.length}×: ${r.when} → skeleton ${r.skeleton}`);
    for (const [s, inst] of insts) {
      const skeleton = inst.skeleton ?? r.skeleton;
      const steps = expandSkeleton(skeleton, inst.p, spec, missing);
      const blocks: string[] = [];
      // One entry per run of steps from the same block.
      for (const st of steps) if (blocks[blocks.length - 1] !== st.block) blocks.push(st.block);
      // Two instances may share an id (e.g. one rule firing on two schemes): suffix -2, -3, ….
      let id = inst.id;
      for (let n = 2; ids.has(id); n++) id = `${inst.id}-${n}`;
      ids.add(id);
      flows.push({
        id,
        name: inst.name,
        why: inst.why,
        rule: r.id,
        type: r.type,
        skeleton,
        group: s ? `Scheme ${s.id}${s.restricted ? " · restricted on purpose" : s.gen ? " · generated by the mock issuer" : ""}` : "Shared · run once",
        schemeId: s ? s.id : null,
        blocks,
        steps,
        params: inst.p,
        needs: r.needs ?? [],
        scenarios: r.scenarios ?? [],
      });
      if (inst.cov) coverage.push([...inst.cov, id]);
      for (const c of inst.covs ?? []) coverage.push([...c, id]);
      log("expand", `${id}: ${blocks.join(" → ")} = ${steps.length} steps`);
    }
  }
  const notFired = (input.rules ?? RULES).filter((r) => !fired[r.id]).map((r) => r.id);
  if (notFired.length) log("rule", `Not fired (condition false for this declaration): ${notFired.join(", ")}`);
  return { flows, coverage, fired, missing: [...missing].sort() };
}
