/**
 * npm run spec:bundle          write spec/ondc-fd-protocol.yaml from spec/src/
 * npm run spec:bundle:check    exit 1 if the bundle is stale (CI)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { bundle, BundleError } from "./bundle.ts";

const specDir = resolve("spec");
const out = join(specDir, "ondc-fd-protocol.yaml");
try {
  const text = bundle(specDir);
  if (process.argv.includes("--check")) {
    if (!existsSync(out) || readFileSync(out, "utf8") !== text) {
      console.error("STALE  spec/ondc-fd-protocol.yaml -- run: npm run spec:bundle");
      process.exit(1);
    }
    console.log("ok     spec/ondc-fd-protocol.yaml is the bundle of spec/src/");
  } else {
    writeFileSync(out, text);
    console.log("wrote  spec/ondc-fd-protocol.yaml. If it changed, update the pin: see spec/README.md");
  }
} catch (e) {
  console.error(e instanceof BundleError ? `error: ${e.message}` : e);
  process.exit(1);
}
