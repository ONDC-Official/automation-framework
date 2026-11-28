import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadSpec } from "@ondc-fd/fd-spec";
import { runChecks } from "./check.ts";
import { renderMarkdown } from "./report.ts";

const { values } = parseArgs({
  options: {
    spec: { type: "string" },
    pin: { type: "string" },
    out: { type: "string" },
  },
});
if (!values.spec) {
  console.error("usage: cli.ts --spec <file> [--pin <file.sha256>] [--out <dir>]");
  process.exit(2);
}
const spec = loadSpec(values.spec, values.pin ?? `${values.spec}.sha256`);
const result = runChecks(spec);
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
