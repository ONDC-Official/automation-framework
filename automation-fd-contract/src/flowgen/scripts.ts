/**
 * The three mock scripts every FD step carries, as in the fixed flows: the engine drafts and
 * judges, so generate returns the engine's draft and validate/requirements always pass.
 */
import { Buffer } from "node:buffer";

// The playground stores mock scripts base64-encoded.
const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");

export const GENERATE_SOURCE = "async function generate(defaultPayload, sessionData) {\n  return sessionData.fd_draft || defaultPayload;\n}\n";
export const VALIDATE_SOURCE = 'function validate(targetPayload, sessionData) {\n  return { valid: true, code: 200, description: "judged by @ondc/fd-contract" };\n}\n';
export const REQUIREMENTS_SOURCE = 'function meetsRequirements(sessionData) {\n  return { valid: true, code: 200, description: "judged by @ondc/fd-contract" };\n}\n';

/** The three scripts, encoded as a playground step's `mock` carries them. */
export const FD_STEP_SCRIPTS = {
  generate: b64(GENERATE_SOURCE),
  validate: b64(VALIDATE_SOURCE),
  requirements: b64(REQUIREMENTS_SOURCE),
} as const;
