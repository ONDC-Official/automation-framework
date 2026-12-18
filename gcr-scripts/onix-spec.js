#!/usr/bin/env node
/**
 * Picks which domain/version the local ONIX api-service serves, and (re)builds it from
 * the latest commit of that branch of automation-specifications.
 *
 *   npm run onix:list                       release-* branches as a domain/version table
 *   npm run onix:use                        interactive picker
 *   npm run onix:use -- TRV11 2.1.0         by domain + version (release-eks-* preferred)
 *   npm run onix:use -- <branch>            any branch by name, draft-* included
 *   npm run onix:use -- 12                  by the number onix:list printed
 *   npm run onix:status                     what is built, and whether its branch moved
 *
 *   --force      regenerate even when the branch's head is already built or cached
 *   --no-image   skip `docker compose build` (the first `npm run dev` builds it instead)
 *
 * One build serves one domain/version (it is what gcr-scripts/dev.js runs from
 * automation-api-service-generator/build-output). Each build is generated from scratch:
 * shallow-clone the branch, `@ondc/build-tools parse` its config/ into build.yaml, run
 * the generator with IS_ONIX_ENABLED, then apply the fixes the generated output needs to
 * run in this topology (the same ones the local-workbench bootstrap applies). The
 * generator's tracked src/config is restored afterwards so its repo stays clean.
 *
 * Builds are cached per branch@sha in .local/onix-builds/, and each gets its own image
 * tag, so switching back to one that is still current is instant. The signing keypair is
 * kept in .local/onix-keys.json and reused by every build, so the registry stub
 * (gcr-scripts/local-registry.js, fed SIGNING_PUBLIC by dev.js) always matches.
 *
 * gcr-scripts/patches/onix-plugins.patch, when present, is applied to the build's clone of
 * automation-beckn-plugins before the image is built: local plugin changes that are not
 * on that repo's main yet (the generator always clones main). The image tag carries the
 * patch's hash, so changing the patch rebuilds the image.
 *
 * Docker names are derived from this folder's name (compose project
 * "<folder>-onix", container "<folder>-api-service-<svc>"), so a second workbench folder
 * on the same machine never adopts this one's container.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const readline = require("readline");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const GEN = path.join(ROOT, "automation-api-service-generator");
const ONIX = path.join(GEN, "build-output");
const LOCAL = path.join(ROOT, ".local");
const BUILDS = path.join(LOCAL, "onix-builds");
const KEYS_FILE = path.join(LOCAL, "onix-keys.json");
const PLUGINS_PATCH = path.join(__dirname, "patches", "onix-plugins.patch");
const RECORD = ".workbench-spec.json"; // inside a build-output: which branch@sha it is
// inside a build-output: the spec it was generated from, which dev.js pushes to the local
// db as a deploy does (the GCR setup page reads what the spec supports from there)
const SPEC_BUILD = ".workbench-build.yaml";
const GIT_BASE = process.env.ONDC_GIT_BASE || "https://github.com/ONDC-Official";
const SPEC_REPO = `${GIT_BASE}/automation-specifications.git`;
const CONFIG_URL = "https://dev-workbench.ondc.tech/config-service";
const SLUG = path.basename(ROOT).toLowerCase().replace(/[^a-z0-9-]+/g, "-");
const PROJECT = `${SLUG}-onix`;

const C = { reset: "\u001b[0m", dim: "\u001b[2m", bold: "\u001b[1m", green: "\u001b[32m", yellow: "\u001b[33m", red: "\u001b[31m" };
const ok = (m) => console.log(`  ${C.green}✓${C.reset} ${m}`);
const note = (m) => console.log(`  ${C.dim}·${C.reset} ${m}`);
const warn = (m) => console.log(`  ${C.yellow}!${C.reset} ${m}`);
function die(m) {
	console.error(`\n  ${C.red}✗ ${m}${C.reset}`);
	process.exit(1);
}

/** Run a command; throws on a non-zero exit. `capture` returns trimmed stdout. */
function run(cmd, args, { cwd = ROOT, env, capture = false } = {}) {
	const r = spawnSync(cmd, args, {
		cwd,
		env: env ? { ...process.env, ...env } : process.env,
		stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
		encoding: "utf8",
	});
	if (r.error) throw r.error;
	if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited with ${r.status}`);
	return capture ? r.stdout.trim() : "";
}
const quiet = (cmd, args, opts = {}) =>
	spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], ...opts });

const readJson = (file) => {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
};
const envValue = (file, key) => {
	if (!fs.existsSync(file)) return "";
	const m = new RegExp(`^\\s*${key}=(.*)$`, "m").exec(fs.readFileSync(file, "utf8"));
	return m ? m[1].trim() : "";
};

// -- branches -------------------------------------------------------------------------

/** Every head of the spec repo: [{ branch, sha }]. */
function remoteHeads() {
	const out = run("git", ["ls-remote", "--heads", SPEC_REPO], { capture: true });
	return out
		.split("\n")
		.filter(Boolean)
		.map((l) => {
			const [sha, ref] = l.split(/\s+/);
			return { sha, branch: ref.replace("refs/heads/", "") };
		});
}

/**
 * The release-* branches as rows { domain, version, branch, sha }. release-<X> and
 * release-eks-<X> are the same domain/version; the eks one (what the hosted workbench
 * deploys) wins. A branch without a trailing version keeps its raw name as the domain.
 */
function releaseRows(heads) {
	const byKey = new Map();
	for (const h of heads) {
		if (!h.branch.startsWith("release-")) continue;
		const rest = h.branch.replace(/^release-(eks-)?/, "");
		const m = /^(.+)-(\d+\.\d+(?:\.\d+)?)$/.exec(rest);
		const row = { domain: m ? m[1] : rest, version: m ? m[2] : "", branch: h.branch, sha: h.sha };
		const key = `${row.domain.toUpperCase()}@${row.version}`;
		const prev = byKey.get(key);
		if (!prev || (h.branch.startsWith("release-eks-") && !prev.branch.startsWith("release-eks-"))) byKey.set(key, row);
	}
	const numeric = (v) => v.split(".").map((n) => n.padStart(4, "0")).join(".");
	return [...byKey.values()].sort(
		(a, b) => a.domain.localeCompare(b.domain, "en", { sensitivity: "base" }) || numeric(a.version).localeCompare(numeric(b.version)),
	);
}

function printTable(rows, active) {
	const w = Math.max(6, ...rows.map((r) => r.domain.length));
	console.log(`\n  ${C.bold}${"#".padStart(3)}  ${"domain".padEnd(w)}  ${"version".padEnd(8)}  branch${C.reset}`);
	rows.forEach((r, i) => {
		const mark = active && active.branch === r.branch ? `  ${C.green}◀ built${active.sha === r.sha ? "" : " (branch has moved)"}${C.reset}` : "";
		console.log(`  ${String(i + 1).padStart(3)}  ${r.domain.padEnd(w)}  ${(r.version || "-").padEnd(8)}  ${C.dim}${r.branch}${C.reset}${mark}`);
	});
	console.log();
}

async function ask(question) {
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	const answer = await new Promise((resolve) => rl.question(question, resolve));
	rl.close();
	return answer.trim();
}

/** Resolve `use` arguments to { branch, sha }. */
async function pickBranch(args, heads) {
	const rows = releaseRows(heads);
	if (args.length === 0) {
		printTable(rows, activeRecord());
		const answer = await ask(`  Pick a number, or type "<domain> <version>" or a branch name: `);
		if (!answer) die("nothing picked");
		args = answer.split(/\s+/);
	}
	const exact = heads.find((h) => h.branch === args[0]);
	if (args.length === 1 && exact) return exact;
	if (args.length === 1 && /^\d+$/.test(args[0])) {
		const row = rows[Number(args[0]) - 1];
		if (!row) die(`no row ${args[0]} - run npm run onix:list`);
		return row;
	}
	if (args.length === 2) {
		const [domain, version] = args;
		const row = rows.find((r) => r.domain.toUpperCase() === domain.toUpperCase() && r.version === version);
		if (row) return row;
		die(`no release-* branch for ${domain} ${version} - run npm run onix:list (or pass a branch name, e.g. draft-${domain}-${version})`);
	}
	die(`could not resolve "${args.join(" ")}" - pass "<domain> <version>", a row number or an exact branch name`);
}

// -- builds ---------------------------------------------------------------------------

const activeRecord = () => readJson(path.join(ONIX, RECORD));
const cacheDir = (rec) => path.join(BUILDS, `${rec.branch}@${rec.sha.slice(0, 12)}`);
const patchSuffix = () =>
	fs.existsSync(PLUGINS_PATCH) ? `-p${crypto.createHash("sha256").update(fs.readFileSync(PLUGINS_PATCH)).digest("hex").slice(0, 8)}` : "";
const imageTag = (rec) => `${PROJECT}:${rec.branch.replace(/[^A-Za-z0-9_.-]/g, "_")}-${rec.sha.slice(0, 12)}${patchSuffix()}`.toLowerCase();

/** Apply gcr-scripts/patches/onix-plugins.patch to the active build's plugins clone, once. */
function applyPluginsPatch() {
	if (!fs.existsSync(PLUGINS_PATCH)) return;
	const plugins = path.join(ONIX, "temp", "automation-beckn-plugins");
	if (!fs.existsSync(plugins)) return warn("no plugins clone in build-output - the plugins patch was not applied");
	const git = (...args) => quiet("git", ["-C", plugins, "apply", ...args, PLUGINS_PATCH]).status === 0;
	if (git("--reverse", "--check")) return note("plugins patch already applied");
	if (!git("--check")) die(`${path.relative(ROOT, PLUGINS_PATCH)} does not apply to the plugins clone - it has fallen behind automation-beckn-plugins main, or the clone carries an older version of the patch (re-run with --force)`);
	git();
	ok("applied the local plugins patch");
}


function onixRunning() {
	if (!fs.existsSync(path.join(ONIX, "docker-compose.yml"))) return false;
	const r = quiet("docker", ["compose", "ps", "-q", "--status", "running"], { cwd: ONIX });
	return r.status === 0 && r.stdout.trim() !== "";
}

/** The workbench signing keypair: reuse the stored one, else adopt build-output's, else mint. */
function signingKeys() {
	const stored = readJson(KEYS_FILE);
	if (stored && stored.signPrivate && stored.signPublic && stored.ukid) return stored;
	const env = path.join(ONIX, ".env");
	let keys = {
		ukid: envValue(env, "UNIQUE_KEY_ID"),
		signPrivate: envValue(env, "SIGNING_PRIVATE"),
		signPublic: envValue(env, "SIGNING_PUBLIC"),
	};
	if (!keys.ukid || !keys.signPrivate || !keys.signPublic) {
		// ed25519 in the libsodium layout the ONDC SDKs use: private = seed || public.
		const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
		const seed = Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url");
		const pub = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
		keys = {
			ukid: `local-${crypto.randomBytes(4).toString("hex")}`,
			signPrivate: Buffer.concat([seed, pub]).toString("base64"),
			signPublic: pub.toString("base64"),
		};
	}
	fs.mkdirSync(LOCAL, { recursive: true });
	fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, "\t") + "\n", { mode: 0o600 });
	return keys;
}

/** Park the current build-output in the cache (or drop it, when it isn't a recorded build). */
function parkCurrent() {
	if (!fs.existsSync(ONIX)) return;
	const rec = activeRecord();
	if (rec && !fs.existsSync(cacheDir(rec))) {
		fs.mkdirSync(BUILDS, { recursive: true });
		fs.renameSync(ONIX, cacheDir(rec));
		note(`cached the previous build (${rec.branch}@${rec.sha.slice(0, 7)})`);
	} else {
		fs.rmSync(ONIX, { recursive: true, force: true });
	}
}

/** The .env and docker-compose.yml this topology needs (see the header comment). */
function writeRuntimeFiles(rec, keys) {
	const serviceName = `onix-${rec.domain}_${rec.version}`.replace(/[:.]/g, "_").toLowerCase();
	fs.writeFileSync(
		path.join(ONIX, ".env"),
		`SUBSCRIBER_ID=workbench.localhost
UNIQUE_KEY_ID=${keys.ukid}
SIGNING_PRIVATE=${keys.signPrivate}
SIGNING_PUBLIC=${keys.signPublic}
IN_HOUSE_REGISTRY=http://host.docker.internal:5010/
IN_HOUSE_URL=http://host.docker.internal:5010/
REDIS_URL=host.docker.internal:6379
REDIS_PASSWORD=
REDIS_USERNAME=
PORT=80
SERVICE_NAME=${serviceName}
DOMAIN=${rec.domain}
DOMAIN_VERSION=${rec.version}
`,
	);
	// The container listens on the port it is published on, because it proxies to the
	// workbench.localhost URLs it hands out. The ONIX_* overrides are what dev.js sets when
	// the monitor fronts it; the defaults give the plain setup.
	const linuxHost = process.platform === "linux" ? `\n      - "host.docker.internal:host-gateway"` : "";
	fs.writeFileSync(
		path.join(ONIX, "docker-compose.yml"),
		`# Generated by gcr-scripts/onix-spec.js for ${rec.branch}@${rec.sha.slice(0, 12)} (${rec.domain} ${rec.version}).
# The project, container and image names are this workbench folder's own, so another
# workbench on this machine never adopts this container.
name: ${PROJECT}
services:
  onix-server:
    platform: linux/amd64
    build:
      context: .
      dockerfile: Dockerfile
    image: ${imageTag(rec)}
    container_name: "${SLUG}-api-service-\${SERVICE_NAME}"
    ports:
      - "\${ONIX_PUBLISH:-\${PORT}}:\${PORT}"
    volumes:
      - ./temp/config:/app/temp/config:ro
    env_file:
      - .env
    extra_hosts:
      - "workbench.localhost:\${ONIX_SELF_HOST:-127.0.0.1}"${linuxHost}
    environment:
      MOCK_SERVER_URL: "\${ONIX_MOCK_SERVER_URL:-http://host.docker.internal:5004/mock}"
      RECORDER_SERVICE_GRPC_URL: "\${ONIX_RECORDER_GRPC_URL:-host.docker.internal:8089}"
      RECORDER_SERVICE_HTTP_URL: "\${ONIX_RECORDER_HTTP_URL:-http://host.docker.internal:8090}"
      IN_HOUSE_REGISTRY: "\${ONIX_REGISTRY_URL:-http://host.docker.internal:5010/}"
    networks:
      - onix-network
    restart: unless-stopped
    healthcheck:
      test:
        [
          "CMD-SHELL",
          "wget -q -O /dev/null http://localhost:$\${PORT:-3000}/health || exit 1",
        ]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 40s

networks:
  onix-network:
    driver: bridge
`,
	);
	fs.writeFileSync(path.join(ONIX, RECORD), JSON.stringify({ ...rec, builtAt: rec.builtAt || new Date().toISOString() }, null, "\t") + "\n");
}

/** Generate build-output from scratch for branch@sha. */
function generate(target, keys) {
	if (!fs.existsSync(path.join(GEN, "node_modules"))) die("automation-api-service-generator has no node_modules - run npm ci in it first");
	const specs = path.join(LOCAL, "specs");
	fs.rmSync(specs, { recursive: true, force: true });
	note(`cloning automation-specifications @ ${target.branch}...`);
	run("git", ["clone", "--quiet", "--depth", "1", "--branch", target.branch, SPEC_REPO, specs]);
	const sha = run("git", ["-C", specs, "rev-parse", "HEAD"], { capture: true });
	note("building build.yaml from its config/ (@ondc/build-tools)...");
	run("npx", ["-y", "@ondc/build-tools@latest", "parse", "-i", "config", "-o", "build.yaml"], { cwd: specs });

	const yaml = require(path.join(GEN, "node_modules/js-yaml"));
	const info = (yaml.load(fs.readFileSync(path.join(specs, "build.yaml"), "utf8")) || {}).info || {};
	if (!info.domain || !info.version) die(`${target.branch}'s build.yaml has no info.domain / info.version`);
	const rec = { branch: target.branch, sha, domain: info.domain, version: String(info.version) };
	ok(`build.yaml for ${rec.domain} ${rec.version} (${target.branch}@${sha.slice(0, 7)})`);

	fs.copyFileSync(path.join(specs, "build.yaml"), path.join(GEN, "src/config/build.yaml"));
	const specBuild = fs.readFileSync(path.join(specs, "build.yaml"));
	try {
		note(`generating the ONIX api-service (clones the beckn plugins and code-generates validations; a few minutes)...`);
		run("npm", ["run", "build", "--silent"], { cwd: GEN });
		run("npm", ["start"], {
			cwd: GEN,
			env: {
				IS_ONIX_ENABLED: "true",
				DOMAIN: rec.domain,
				VERSION: rec.version,
				PORT: "80",
				SUBSCRIBER_ID: "workbench.localhost",
				UKID: keys.ukid,
				SIGN_PRIVATE_KEY: keys.signPrivate,
				SIGN_PUBLIC_KEY: keys.signPublic,
				IN_HOUSE_REGISTRY: "http://host.docker.internal:5010/",
				REDIS_USERNAME: "",
				REDIS_PASSWORD: "",
				CONFIG_SERVICE_URL: CONFIG_URL,
				MOCK_SERVER_URL: "http://host.docker.internal:5004/mock",
				RECORDER_SERVICE_HTTP_URL: "http://host.docker.internal:8090",
				RECORDER_SERVICE_GRPC_URL: "host.docker.internal:8089",
			},
		});
	} finally {
		// The generator reads and writes its tracked src/config; put the repo back.
		quiet("git", ["-C", GEN, "checkout", "--", "src/config"]);
		quiet("git", ["-C", GEN, "clean", "-fdq", "--", "src/config"]);
		fs.rmSync(specs, { recursive: true, force: true });
	}
	if (!fs.existsSync(path.join(ONIX, "Dockerfile"))) die("the generator produced no build-output/Dockerfile");
	fs.writeFileSync(path.join(ONIX, SPEC_BUILD), specBuild);
	return rec;
}

function buildImage(rec, noImage) {
	if (quiet("docker", ["image", "inspect", imageTag(rec)]).status === 0) {
		note(`image ${imageTag(rec)} already built`);
		return;
	}
	if (noImage) return note("--no-image: the first `npm run dev` builds the image");
	if (quiet("docker", ["info"]).status !== 0) return warn("Docker is not running - the first `npm run dev` builds the image instead");
	note("building the ONIX image (linux/amd64; a few minutes, longer under emulation)...");
	run("docker", ["compose", "build"], { cwd: ONIX });
	ok(`image ${imageTag(rec)}`);
}

// -- commands -------------------------------------------------------------------------

async function cmdUse(args) {
	const force = args.includes("--force");
	const noImage = args.includes("--no-image");
	args = args.filter((a) => !a.startsWith("--"));

	const heads = remoteHeads();
	const target = await pickBranch(args, heads);
	console.log(`\n${C.bold}ONIX → ${target.branch}${C.reset} ${C.dim}(${target.sha.slice(0, 12)})${C.reset}`);
	if (onixRunning()) die("the ONIX container is running - stop `npm run dev` (Ctrl-C) first, then re-run this");

	const keys = signingKeys();
	const active = activeRecord();
	if (!force && active && active.branch === target.branch && active.sha === target.sha) {
		ok(`already built at the branch's latest commit (${active.domain} ${active.version})`);
		applyPluginsPatch();
		writeRuntimeFiles(active, keys);
		buildImage(active, noImage);
		return;
	}
	parkCurrent();
	const cached = { branch: target.branch, sha: target.sha };
	if (!force && fs.existsSync(cacheDir(cached))) {
		fs.renameSync(cacheDir(cached), ONIX);
		const rec = activeRecord();
		applyPluginsPatch();
		writeRuntimeFiles(rec, keys);
		ok(`restored the cached build (${rec.domain} ${rec.version})`);
		buildImage(rec, noImage);
	} else {
		fs.rmSync(cacheDir(cached), { recursive: true, force: true });
		const rec = generate(target, keys);
		applyPluginsPatch();
		writeRuntimeFiles(rec, keys);
		ok(`build-output for ${rec.domain} ${rec.version}`);
		buildImage(rec, noImage);
	}
	console.log(`\n  Next: ${C.bold}npm run dev${C.reset} - the api-service at http://workbench.localhost/api-service serves it.\n`);
}

function cmdStatus() {
	const rec = activeRecord();
	if (!rec) {
		warn("no build recorded in build-output - run npm run onix:use");
	} else {
		const head = quiet("git", ["ls-remote", SPEC_REPO, `refs/heads/${rec.branch}`]).stdout || ""; // exact ref: a bare name also matches */<name>
		const latest = head.split(/\s+/)[0];
		console.log(`\n  ${C.bold}${rec.domain} ${rec.version}${C.reset}  ${rec.branch}@${rec.sha.slice(0, 12)}  ${C.dim}built ${rec.builtAt || "?"}${C.reset}`);
		if (!latest) warn("could not reach GitHub to check the branch head");
		else if (latest === rec.sha) ok("up to date with the branch's latest commit");
		else warn(`the branch has moved to ${latest.slice(0, 12)} - npm run onix:use -- ${rec.branch}`);
		const image = quiet("docker", ["image", "inspect", imageTag(rec)]).status === 0;
		(image ? note : warn)(`image ${imageTag(rec)} ${image ? "built" : "not built yet"}${onixRunning() ? ", running" : ""}`);
	}
	const cached = fs.existsSync(BUILDS) ? fs.readdirSync(BUILDS) : [];
	if (cached.length) note(`cached builds: ${cached.join(", ")}`);
	console.log();
}

async function main() {
	const [cmd = "status", ...args] = process.argv.slice(2);
	if (cmd === "list") printTable(releaseRows(remoteHeads()), activeRecord());
	else if (cmd === "use") await cmdUse(args);
	else if (cmd === "status") cmdStatus();
	else {
		console.log(fs.readFileSync(__filename, "utf8").split("\n").slice(2, 16).map((l) => l.replace(/^ \* ?/, "")).join("\n"));
		process.exit(cmd === "help" || cmd === "--help" ? 0 : 1);
	}
}

main().catch((e) => die(e.message));
