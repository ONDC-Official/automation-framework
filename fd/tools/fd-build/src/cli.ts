/**
 * npm run fd:build    check fd/spec and write the build to build/ONDC-FIS14-FD-<version>.yaml
 * npm run fd:load     build, then load it into automation-db (as @ondc/build-tools push-to-db does)
 *
 *   FD_DB_URL   automation-db, default http://localhost:5001
 *   FD_DB_KEY   its API key (x-api-key)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { stringify } from "yaml";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { loadTemplates } from "@ondc-fd/fd-templates";
import { BuildError, buildFd } from "./build.ts";

const load = process.argv.includes("--load");
try {
  const { build, flows, steps } = buildFd(resolve("spec"), loadRouteTable().routes, loadTemplates());
  const info = build["info"] as { domain: string; version: string };
  const text = stringify(build, { lineWidth: 0, aliasDuplicateObjects: false });
  mkdirSync("build", { recursive: true });
  const out = join("build", `${info.domain.replace(/:/g, "-")}-${info.version}.yaml`);
  writeFileSync(out, text);
  console.log(`built  ${out}: ${info.domain} ${info.version}, ${flows} flows, ${steps} steps`);
  if (load) {
    const url = (process.env["FD_DB_URL"] ?? "http://localhost:5001").replace(/\/+$/, "");
    const key = process.env["FD_DB_KEY"];
    if (!key) throw new Error("set FD_DB_KEY to automation-db's API key");
    const form = new FormData();
    form.append("spec", new Blob([gzipSync(Buffer.from(text, "utf8"))], { type: "application/gzip" }), "build.yaml.gz");
    const r = await fetch(`${url}/protocol-specs/specs`, { method: "POST", headers: { "x-api-key": key }, body: form });
    const body = await r.text();
    if (!r.ok) throw new Error(`automation-db refused the build: HTTP ${r.status} ${body.slice(0, 2000)}`);
    console.log(`loaded into ${url}: ${body.slice(0, 400)}`);
  }
} catch (e) {
  console.error(e instanceof BuildError ? `fd:build: ${e.message}` : `fd:build: ${(e as Error).message}`);
  process.exit(1);
}
