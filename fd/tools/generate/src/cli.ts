import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { generateAll, OUTPUTS } from "./generate.ts";

const { values } = parseArgs({ options: { root: { type: "string", default: "." }, check: { type: "boolean", default: false } } });
const root = resolve(values.root ?? ".");

let files: ReturnType<typeof generateAll>;
try {
  files = generateAll(root);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}

let stale = 0;
for (const [key, rel] of Object.entries(OUTPUTS) as [keyof typeof OUTPUTS, string][]) {
  const path = join(root, rel);
  const next = files[key];
  if (values.check) {
    const current = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    if (current !== next) {
      stale++;
      console.error(`STALE  ${rel}  — run: npm run generate`);
    } else {
      console.log(`ok     ${rel}`);
    }
  } else {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, next);
    console.log(`wrote  ${rel}`);
  }
}
process.exit(stale === 0 ? 0 : 1);
