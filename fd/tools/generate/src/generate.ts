import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LoadedSpec } from "@ondc-fd/fd-spec";
import { loadSpec, parseSpecText } from "@ondc-fd/fd-spec";
import { stableStringify } from "@ondc-fd/fd-routes";
import { runChecks } from "@ondc-fd/spec-check";
import { buildErrorCatalogue } from "./catalogue.ts";
import { GenerateError } from "./errors-util.ts";
import { buildRouteTable } from "./routes.ts";
import { buildSchemaBundle } from "./schemas.ts";
import { buildTemplates } from "./templates.ts";
import type { PrdFixture, ScenarioFixture } from "./trace.ts";
import { buildTraceability } from "./trace.ts";

/** Paths relative to the fd/ workspace root. */
export const OUTPUTS = {
  routes: "packages/fd-routes/generated/routes.json",
  schemas: "packages/fd-schemas/generated/schemas.json",
  errors: "packages/fd-errors/generated/errors.json",
  templates: "packages/fd-templates/generated/templates.json",
  traceability: "traceability/matrix.json",
} as const;

export const INPUTS = {
  spec: "spec/ondc-fd-protocol.yaml",
  pin: "spec/ondc-fd-protocol.yaml.sha256",
  supplement: "spec/supplements/error-codes.yaml",
  prd: "upstream/prd.json",
  scenarios: "upstream/scenarios.json",
  provenance: "upstream/PROVENANCE.json",
} as const;

/** Every generated file, as the exact bytes to write. Deterministic: same inputs, same bytes. */
export function generateAll(root: string): Record<keyof typeof OUTPUTS, string> {
  const spec: LoadedSpec = loadSpec(join(root, INPUTS.spec), join(root, INPUTS.pin));
  const supplementPath = join(root, INPUTS.supplement);
  const supplement = parseSpecText(readFileSync(supplementPath, "utf8"), supplementPath);

  // Nothing is generated from a spec the checker rejects.
  const check = runChecks(spec, { doc: supplement, path: INPUTS.supplement });
  const errors = check.findings.filter((f) => f.severity === "error");
  if (errors.length > 0) {
    throw new GenerateError(`spec check has ${errors.length} error(s); fix them first:\n${errors.map((e) => `  ${e.rule} ${e.at}: ${e.message}`).join("\n")}`);
  }

  const provenance = JSON.parse(readFileSync(join(root, INPUTS.provenance), "utf8")) as {
    appliesToSpecSha256: string;
    sources: Record<string, string>;
  };
  if (provenance.appliesToSpecSha256 !== spec.sha256) {
    throw new GenerateError(`upstream fixtures were exported for spec ${provenance.appliesToSpecSha256}, not ${spec.sha256}; re-export them`);
  }
  const prd = JSON.parse(readFileSync(join(root, INPUTS.prd), "utf8")) as PrdFixture;
  const scenarios = JSON.parse(readFileSync(join(root, INPUTS.scenarios), "utf8")) as ScenarioFixture[];
  const sha = (file: string): string => {
    const value = provenance.sources[file];
    if (value === undefined) throw new GenerateError(`upstream/PROVENANCE.json records no hash for ${file}`);
    return value;
  };

  const routes = buildRouteTable(spec);
  const schemas = buildSchemaBundle(spec);
  const catalogue = buildErrorCatalogue(spec, supplement);
  const templates = buildTemplates(spec, routes, schemas);
  const traceability = buildTraceability(routes, catalogue, prd, scenarios, {
    "fd-prd-v3.md": sha("fd-prd-v3.md"),
    "docs-site/docs/getting-started/testing.md": sha("docs-site/docs/getting-started/testing.md"),
  });
  return {
    routes: stableStringify(routes),
    schemas: stableStringify(schemas),
    errors: stableStringify(catalogue),
    templates: stableStringify(templates),
    traceability: stableStringify(traceability),
  };
}
