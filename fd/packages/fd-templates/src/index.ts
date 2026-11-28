import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const TEMPLATES_FORMAT = "fd-templates/1";
export const TEMPLATES_PATH = fileURLToPath(new URL("../generated/templates.json", import.meta.url));

export interface Template {
  body: unknown;
  /** `example:<Name>` · `example:<Name> as <action> (from <action>)` · `assembled`. */
  source: string;
}

export interface Templates {
  format: typeof TEMPLATES_FORMAT;
  spec: { version: string; sha256: string };
  templates: { [action: string]: { request?: Template; response?: Template } };
}

export class TemplatesError extends Error {}

export function loadTemplates(path = TEMPLATES_PATH, expectedSpecSha256?: string): Templates {
  const t = JSON.parse(readFileSync(path, "utf8")) as Templates;
  if (t.format !== TEMPLATES_FORMAT) throw new TemplatesError(`${path}: format is ${t.format}`);
  if (expectedSpecSha256 !== undefined && t.spec.sha256 !== expectedSpecSha256) {
    throw new TemplatesError(`${path}: generated from spec ${t.spec.sha256}, expected ${expectedSpecSha256}`);
  }
  return t;
}
