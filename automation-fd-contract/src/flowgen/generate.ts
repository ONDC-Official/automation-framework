/**
 * The one entry point: a declaration in, the session's flows out, each compiled to a playground
 * runner config. Deterministic: the same spec, pack and declaration give the same flows, and the
 * result carries the pack and declaration hashes so a session can say what its flows came from.
 */
import { createHash } from "node:crypto";
import { isRecord } from "../json.js";
import { canonicalize } from "../jcs.js";
import type { RouteIndex } from "../routes.js";
import { parseSpec, type SpecDocument } from "../spec.js";
import { buildFlows, type GeneratedFlow } from "./build.js";
import { compileFlow, playgroundFlowId, type CompileNote, type PlaygroundFlowConfig } from "./compile-pwb.js";
import { validateDeclaration, type DeclarationCheck, type DeclarationFinding, type FdDeclaration } from "./declaration.js";
import { schemeFacts } from "./facts.js";
import { fixturesFor, withSchemeInputs, type SessionFixtures } from "./fixtures.js";
import { packSha256 } from "./pack.js";
import { ENGINE_FEATURES, runnability, selfPlayable } from "./runnable.js";
import { indexSpec } from "./spec-index.js";
import type { FlowgenRole, SchemeFacts } from "./types.js";
import { ACTION_GROUPS, label, reservedValues } from "./vocab.js";

export interface GenerateInput {
  /** The FD OpenAPI spec, as text or parsed. */
  spec: string | SpecDocument;
  /** A route table index for the spec; derived from it when absent. */
  routes?: RouteIndex;
  /** The role of the participant under test (the session's), checked against the declaration's. */
  role?: FlowgenRole;
  /** The participant's capability declaration; validated here, so any value is accepted. */
  declaration: unknown;
  /** Features the workbench has; ENGINE_FEATURES by default. */
  features?: ReadonlySet<string>;
}

/** A generated flow with its playground id and whether the workbench can run it today. */
export interface FlowSummary extends GeneratedFlow {
  /** The playground flow id (`fdg_…`), the key of its runner config. */
  flowId: string;
  runnable: boolean;
  /** Features the flow needs that the workbench lacks; empty when runnable. */
  waitsOn: string[];
  /** Playable workbench against workbench (testing mode): no deliberate deviation. */
  selfPlayable: boolean;
}

export interface GenerateResult {
  /** No participant-level error, nothing missing from the spec or pack, and at least one flow. */
  ok: boolean;
  /** The declared role; null when it isn't one of the two. */
  role: FlowgenRole | null;
  /** The spec version the flows were generated against. */
  release: string;
  findings: DeclarationFinding[];
  checks: DeclarationCheck[];
  flows: FlowSummary[];
  /** Playground flow id → runner config, for every flow (runnable or not). */
  runnerConfigs: Record<string, PlaygroundFlowConfig>;
  /** Directives the mock cannot apply, left to the tester (see compile-pwb.ts). */
  notes: CompileNote[];
  /** Coverage rows: [scope, field, value, flow id]. */
  coverage: string[][];
  /** Schemes as the rules saw them. */
  schemes: SchemeFacts[];
  /** Schemes and action groups left out, with why. */
  skipped: string[];
  /** Actions or blocks the pack names that the spec or pack does not have; empty when the pack is sound. */
  missing: string[];
  /** What each stage did, in order, for a UI to show how the flows were reached. */
  trace: { stage: string; text: string }[];
  packSha256: string;
  /** sha256 of the declaration in canonical JSON (JCS), so key order and spacing don't change it. */
  declarationSha256: string;
  /**
   * The engine's fixtures for this session, built from the declaration: every scheme above, priced,
   * with the terms the investor side books each one with. Null when nothing was generated.
   */
  fixtures: SessionFixtures | null;
}

const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

/** Validates the declaration, then generates and compiles its flows; see GenerateResult. */
export function generateFlows(input: GenerateInput): GenerateResult {
  const spec = parseSpec(input.spec);
  const index = indexSpec(spec, input.routes);
  const reserved = reservedValues(spec);
  const trace: { stage: string; text: string }[] = [];
  const log = (stage: string, text: string): void => {
    trace.push({ stage, text });
  };
  const declarationSha256 = sha256(canonicalize(input.declaration) ?? "null");
  // The result when generation stops early: findings and checks only.
  const empty = (role: FlowgenRole | null, findings: DeclarationFinding[], checks: DeclarationCheck[]): GenerateResult => ({
    ok: false,
    role,
    release: index.release,
    findings,
    checks,
    flows: [],
    runnerConfigs: {},
    notes: [],
    coverage: [],
    schemes: [],
    skipped: [],
    missing: [],
    trace,
    packSha256: packSha256(),
    declarationSha256,
    fixtures: null,
  });

  const report = validateDeclaration(input.declaration, spec, reserved);
  const findings = [...report.findings];
  const declared = isRecord(input.declaration) && isRecord(input.declaration.participant) ? input.declaration.participant.role : undefined;
  const role: FlowgenRole | null = declared === "DEPOSIT_ISSUER" || declared === "INVESTOR_APP" ? declared : null;
  if (input.role && role && input.role !== role)
    findings.push({ level: "error", scope: "Participant", message: `the declaration is for ${role}, but the participant under test is ${input.role}` });
  log("validate", `Declaration validation: ${findings.filter((f) => f.level === "error").length} error(s), ${findings.filter((f) => f.level === "warning").length} warning(s)`);
  // Participant-level errors stop generation; a scheme with errors is only left out.
  if (!role || findings.some((f) => f.level === "error" && f.scope === "Participant")) return empty(role, findings, report.checks);

  const decl = input.declaration as FdDeclaration;
  const groups = new Set(decl.participant.actionGroups.filter((g) => (ACTION_GROUPS as readonly string[]).includes(g)));
  log("snapshot", `Declaration read: ${role} ${decl.participant.subscriberId ?? ""}, actionGroups [${[...groups].join(", ")}]`);
  log("spec", `Spec FD ${index.release}: ${index.routes.routes.length} routes, ${reserved.size} reserved values`);

  const facts = schemeFacts(decl, reserved);
  for (const t of facts.log) log("facts", t);
  const skipped = [...facts.skipped];
  // Scheme ids with a validation error (scope `Scheme <id>`).
  const bad = new Set(findings.filter((f) => f.level === "error" && f.scope.startsWith("Scheme ")).map((f) => f.scope.slice(7)));
  const schemes = facts.schemes.filter((s) => {
    if (bad.has(s.id)) {
      skipped.push(`Scheme ${s.id}: declaration validation errors, no flows until fixed`);
      log("skip", `Scheme ${s.id} skipped: declaration validation errors`);
      return false;
    }
    // Nothing to book with: such a scheme yields no flows (validation reports it when Booking is declared).
    return s.kyc.length > 0 && s.pay.length > 0;
  });
  const off = ACTION_GROUPS.filter((g) => !groups.has(g));
  if (off.length) skipped.push(`Not declared, so not tested: ${off.map(label).join(", ")}`);

  const built = buildFlows({ iss: role === "DEPOSIT_ISSUER", groups, capabilities: isRecord(decl.participant.capabilities) ? decl.participant.capabilities : {}, schemes, reserved, spec: index, log });
  if (built.missing.length) log("check", `Not found in the spec or pack: ${built.missing.join(", ")}`);

  const session = fixturesFor({ declaration: decl, schemes });
  for (const t of session.log) log("fixtures", t);

  const runnerConfigs: Record<string, PlaygroundFlowConfig> = {};
  const notes: CompileNote[] = [];
  const flows: FlowSummary[] = built.flows.map((g) => {
    // Fill in the scheme's booking terms from the fixtures before compiling, so configs carry them.
    const f = withSchemeInputs(g, session, role);
    const { config, notes: n } = compileFlow(f, index, { role, version: index.release });
    runnerConfigs[config.meta.flowId] = config;
    notes.push(...n);
    return { ...f, flowId: playgroundFlowId(f.id), ...runnability(f, input.features ?? ENGINE_FEATURES, role), selfPlayable: selfPlayable(f) };
  });
  const ids = new Set(flows.map((f) => f.flowId));
  // playgroundFlowId is lossy (case and punctuation fold), so two flow ids could meet.
  if (ids.size !== flows.length) findings.push({ level: "error", scope: "Participant", message: "two generated flows compile to the same playground flow id" });
  log("done", `${flows.length} flows (${flows.filter((f) => f.runnable).length} runnable), ${flows.reduce((a, f) => a + f.steps.length, 0)} steps`);

  return {
    // A scheme with errors is left out (listed in `skipped`); the session still gets the others.
    ok: !findings.some((f) => f.level === "error" && f.scope === "Participant") && built.missing.length === 0 && flows.length > 0,
    role,
    release: index.release,
    findings,
    checks: report.checks,
    flows,
    runnerConfigs,
    notes,
    coverage: built.coverage,
    schemes,
    skipped,
    missing: built.missing,
    trace,
    packSha256: packSha256(),
    declarationSha256,
    fixtures: session,
  };
}
