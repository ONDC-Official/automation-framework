import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { loadSpec, parseSpecText } from "@ondc-fd/fd-spec";
import { runChecks } from "./check.ts";
import { renderMarkdown } from "./report.ts";

const { values } = parseArgs({
  options: {
    spec: { type: "string" },
    pin: { type: "string" },
    out: { type: "string" },
    supplement: { type: "string" },
  },
});
if (!values.spec) {
  console.error("usage: cli.ts --spec <file> [--pin <file.sha256>] [--supplement <error-codes.yaml>] [--out <dir>]");
  process.exit(2);
}
const spec = loadSpec(values.spec, values.pin ?? `${values.spec}.sha256`);
const supplementPath = values.supplement ?? join(dirname(values.spec), "supplements", "error-codes.yaml");
const supplement = existsSync(supplementPath)
  ? { doc: parseSpecText(readFileSync(supplementPath, "utf8"), supplementPath), path: supplementPath }
  : undefined;
const result = runChecks(spec, supplement);
const json = JSON.stringify(result, null, 2) + "\n";
const md = renderMarkdown(result);
if (values.out) {
  mkdirSync(values.out, { recursive: true });
  writeFileSync(join(values.out, "spec-check.json"), json);
  writeFileSync(join(values.out, "spec-check.md"), md);
}
const c = result.counts;
console.log(`spec ${spec.sha256.slice(0, 12)}: ${c["actions"]} actions, ${c["errors"]} errors, ${c["warnings"]} warnings, ${c["infos"]} notes`);
process.exit(c["errors"] === 0 ? 0 : 1);
