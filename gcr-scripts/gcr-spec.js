#!/usr/bin/env node
/**
 * Pushes the GCR compliance flows from the local automation-specifications clone
 * (branch draft-gcr-*) into the local automation-db, the way that branch's CI does
 * for a deployed environment.
 *
 *   npm run gcr:push             regenerate flows, parse, push, clear the mock's cache
 *   npm run gcr:push -- --check  regenerate + parse only (no db needed)
 *
 * Steps: gcr-flows/build.js writes config/flows from its sources; `@ondc/build-tools
 * parse` merges config/ into .local/gcr/build.yaml (then `validate` and
 * `gen-rag-table`, as CI does); `push-to-db` stores it under the
 * build key ONDC:GCR, so no retail build is touched; the mock service is told to drop
 * its cached GCR flow configs. The local config service (gcr-scripts/dev.js, port 5003)
 * serves them from the db under /gcr/*.
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const SPEC = path.join(ROOT, "automation-specifications");
const OUT = path.join(ROOT, ".local/gcr");
const BUILD = path.join(OUT, "build.yaml");
const GCR_DOMAIN = "ONDC:GCR";
const DB_URL = process.env.GCR_DB_URL || "http://localhost:5001";
const MOCK_URL = process.env.GCR_MOCK_URL || "http://localhost:5004/mock/playground";

const C = { reset: "\u001b[0m", dim: "\u001b[2m", green: "\u001b[32m", yellow: "\u001b[33m", red: "\u001b[31m" };
const ok = (m) => console.log(`  ${C.green}✓${C.reset} ${m}`);
const note = (m) => console.log(`  ${C.dim}·${C.reset} ${m}`);
const warn = (m) => console.log(`  ${C.yellow}!${C.reset} ${m}`);
function die(m) {
	console.error(`\n  ${C.red}✗ ${m}${C.reset}`);
	process.exit(1);
}

function run(cmd, args, { cwd = ROOT, env } = {}) {
	const r = spawnSync(cmd, args, { cwd, env: env ? { ...process.env, ...env } : process.env, stdio: "inherit" });
	if (r.error) throw r.error;
	if (r.status !== 0) die(`${cmd} ${args.join(" ")} exited with ${r.status}`);
}
const envValue = (file, key) => {
	if (!fs.existsSync(file)) return "";
	const m = new RegExp(`^\\s*${key}=(.*)$`, "m").exec(fs.readFileSync(file, "utf8"));
	return m ? m[1].trim() : "";
};

async function main() {
	const checkOnly = process.argv.includes("--check");
	if (!fs.existsSync(path.join(SPEC, "config/index.yaml")))
		die("automation-specifications is not cloned into the workspace (branch draft-gcr-1.0.0)");
	const domain = (/^\s*domain:\s*(\S+)/m.exec(fs.readFileSync(path.join(SPEC, "config/index.yaml"), "utf8")) || [])[1];
	if (domain !== GCR_DOMAIN)
		die(`automation-specifications is on a ${domain} branch - check out draft-gcr-1.0.0 (refusing to push a retail build)`);

	const flows = path.join(SPEC, "gcr-flows");
	if (!fs.existsSync(path.join(flows, "node_modules"))) run("npm", ["install", "--no-package-lock", "--silent"], { cwd: flows });
	run(process.execPath, ["build.js"], { cwd: flows });
	ok("flow configs generated from gcr-flows/src");

	fs.mkdirSync(OUT, { recursive: true });
	run("npx", ["-y", "@ondc/build-tools@latest", "parse", "-i", "config", "-o", BUILD], { cwd: SPEC });
	run("npx", ["-y", "@ondc/build-tools@latest", "validate", "-i", BUILD], { cwd: SPEC });
	ok(`build.yaml for ${GCR_DOMAIN} at ${path.relative(ROOT, BUILD)}`);
	if (checkOnly) return;
	run("npx", ["-y", "@ondc/build-tools@latest", "gen-rag-table", "-i", BUILD, "-o", path.join(OUT, "generated")], { cwd: OUT });

	const key = process.env.X_API_KEY || envValue(path.join(ROOT, "automation-db/.env"), "API_SERVICE_KEY");
	if (!key) warn("no API_SERVICE_KEY in automation-db/.env - pushing without an x-api-key");
	note(`pushing to automation-db at ${DB_URL}...`);
	run("npx", ["-y", "@ondc/build-tools@latest", "push-to-db", "-f", BUILD, "-t", path.join(OUT, "generated/raw_table.json"), "-u", DB_URL, ...(key ? ["-k", key] : [])], { cwd: OUT });
	ok("GCR build stored in automation-db");

	// GCR flow configs are cached by the mock under "ONDC:GCR@<session domain>".
	try {
		const res = await fetch(`${MOCK_URL}/backdoor/clear-flows?domain=${encodeURIComponent(GCR_DOMAIN + "*")}`, { method: "DELETE" });
		if (res.ok) ok("mock service flow cache cleared");
		else warn(`mock service answered ${res.status} to clear-flows`);
	} catch {
		note("mock service is not running - nothing to clear");
	}
}

main().catch((e) => die(e.message));
