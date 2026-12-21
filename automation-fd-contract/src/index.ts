/**
 * @ondc/fd-contract — the ONDC:FIS14:FD protocol's rules, encoded once, for Protocol
 * Workbench: used by the mock (to behave as a correct issuer or investor app) and by the
 * report service (to judge a recorded journey, failing closed).
 */
export * from "./json.js";
export * from "./spec.js";
export * from "./routes.js";
export * from "./catalogue.js";
export * from "./requirements.js";
export * from "./state.js";
export * from "./envelope.js";
export * from "./jcs.js";
export * from "./digest.js";
export * from "./fixtures/index.js";
export * from "./engine/state.js";
export * from "./engine/types.js";
export * from "./engine/rules.js";
export { applyMutations, parseJsonPath, ScenarioError, type FdScenario } from "./engine/scenario.js";
export { EngineError, WORKBENCH_CODES } from "./engine/kit.js";
export { selectResults } from "./engine/discovery.js";
export { createEngine } from "./engine/engine.js";
export * from "./scenarios.js";
export * from "./spec-diff.js";
export * from "./sla.js";
// Namespaced (`flowgen.generateFlows`, …) so flowgen's short names can't clash with the package's own.
export * as flowgen from "./flowgen/index.js";
