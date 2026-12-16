/**
 * A generated flow → a playground runner config, in the shape of the fixed flows it replaces
 * (`config/flows/FIXED_DEPOSIT/*.yaml`): one step per message in `planFlow`'s order, owner BAP for
 * the investor app and BPP for the issuer, and the engine directives in
 * `mock.defaultPayload.fdScenario` (`userInputs` inside it).
 *
 * Directives go on the steps the mock drafts:
 * - a message the mock sends carries its own directives and inputs;
 * - when the participant under test sends an async request, the mock drafts the callback, which
 *   carries the answer directives (`expectError`, `mutate`, `staleSnapshot`, …) and inputs;
 * - when it sends a SYNC request, the mock answers in the same step, which carries them.
 * Directives that shape a message the participant sends cannot be applied by the mock: they are
 * written into the step's description for the tester and reported as notes.
 *
 * Runner steps (a page the tester completes, a timer, a check) are not playground steps: their
 * text goes into the description of the next step.
 */
import { FD_DOMAIN } from "../routes.js";
import type { GeneratedFlow } from "./build.js";
import { ANSWER_DIRECTIVES, planFlow, type PlannedMessage } from "./plan.js";
import { FD_STEP_SCRIPTS } from "./scripts.js";
import type { SpecIndex } from "./spec-index.js";
import type { FlowgenRole, Side } from "./types.js";

export interface PlaygroundStep {
  api: string;
  action_id: string;
  owner: "BAP" | "BPP";
  responseFor: string | null;
  unsolicited: false;
  description: string;
  mock: {
    generate: string;
    validate: string;
    requirements: string;
    defaultPayload: Record<string, unknown>;
    saveData: Record<string, never>;
    inputs: Record<string, never>;
  };
}

export interface PlaygroundFlowConfig {
  meta: { domain: string; version: string; flowId: string };
  transaction_data: { transaction_id: string; latest_timestamp: string };
  steps: PlaygroundStep[];
  transaction_history: [];
  validationLib: "";
  helperLib: "";
}

export interface CompileNote {
  flowId: string;
  actionId: string;
  text: string;
}

export interface CompileOptions {
  /** The role of the participant under test; the mock plays the other one. */
  role: FlowgenRole;
  version: string;
}

const ownerOf = (side: Side): "BAP" | "BPP" => (side === "INV" ? "BAP" : "BPP");
const nonEmpty = (o: Record<string, unknown>): boolean => Object.keys(o).length > 0;

/** `S-1/booking/A` → `fdg_s_1_booking_a`. */
export function playgroundFlowId(flowId: string): string {
  return `fdg_${flowId.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;
}

const fdScenario = (directives: Record<string, unknown>, inputs: Record<string, unknown>): Record<string, unknown> | undefined => {
  const s: Record<string, unknown> = { ...directives };
  if (nonEmpty(inputs)) s.userInputs = inputs;
  return nonEmpty(s) ? s : undefined;
};

export function compileFlow(flow: GeneratedFlow, spec: SpecIndex, opts: CompileOptions): { config: PlaygroundFlowConfig; notes: CompileNote[] } {
  const npSide: Side = opts.role === "INVESTOR_APP" ? "INV" : "ISS";
  const flowId = playgroundFlowId(flow.id);
  const plan = planFlow(flow, spec);
  const notes: CompileNote[] = [];

  const steps = plan.messages.map((m: PlannedMessage): PlaygroundStep => {
    const mockSends = m.side !== npSide;
    let scenario: Record<string, unknown> | undefined;
    let description = [...m.before.map((b) => `[${b.runner}] ${b.text}${b.expect ? ` (${b.expect})` : ""}`), m.description].join("\n");
    if (mockSends) scenario = fdScenario(m.scenario, m.inputs);
    else {
      // The participant sends it: the mock can shape only a SYNC answer drafted in this step.
      if (m.kind === "request" && m.mode === "SYNC") scenario = fdScenario(m.answerScenario, m.answerInputs);
      const unapplied = Object.entries(m.scenario).filter(([k]) => !(m.mode !== "WEBHOOK" && ANSWER_DIRECTIVES.has(k)));
      if (unapplied.length) {
        description += `\n[tester] send it with: ${unapplied.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")}`;
        notes.push({ flowId, actionId: m.actionId, text: `${unapplied.map(([k]) => k).join(", ")} shape a message the participant sends; the tester applies them` });
      }
    }
    return {
      api: m.api,
      action_id: m.actionId,
      owner: ownerOf(m.side),
      responseFor: m.responseFor,
      unsolicited: false,
      description,
      mock: { ...FD_STEP_SCRIPTS, defaultPayload: scenario ? { fdScenario: scenario } : {}, saveData: {}, inputs: {} },
    };
  });
  const last = steps[steps.length - 1];
  if (plan.after.length && last) last.description += `\n${plan.after.map((b) => `[${b.runner}] ${b.text}`).join("\n")}`;

  return {
    config: {
      meta: { domain: FD_DOMAIN, version: opts.version, flowId },
      transaction_data: { transaction_id: "00000000-0000-4000-8000-000000000000", latest_timestamp: "1970-01-01T00:00:00.000Z" },
      steps,
      transaction_history: [],
      validationLib: "",
      helperLib: "",
    },
    notes,
  };
}
