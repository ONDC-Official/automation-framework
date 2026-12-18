#!/usr/bin/env node
/**
 * Checks the GCR compliance flows against every retail domain they serve, offline. Each
 * step's generate code runs with that domain's template (automation-specifications/
 * gcr-flows), and the payload is validated as that domain's ONIX build would: the JSON
 * schemas ONIX's schemavalidator loads (ondc-code-generator `schema`) and the domain's
 * L1 rules (ondc-code-generator, as the api-service generates them).
 *
 *   npm run gcr:validate                    all retail domain/versions GCR serves
 *   npm run gcr:validate -- RET12@1.2.5     chosen ones
 *   --verbose    print every failing rule, not only the first per payload
 *   --refresh    rebuild the domains' validators from the latest branch heads
 *
 * What has to pass:
 *   GCR -> NP       the domain schema (ONIX validates the mock's calls). L1 findings are
 *                   reported as notes: GCR should serve catalogues the domain accepts. The
 *                   index (provider IDs only) and GCR's search (payment terms only, as the
 *                   GCR PRD sends it) are GCR formats, so the index gets no L1 at all.
 *   NP -> GCR       schema and L1, for seller and buyer apps alike. The stub sends these.
 *                   As in ONIX's GCR mode (ondc-validator/gcr.go in the plugins patch), what
 *                   GCR adds is checked by GCR's rules and the domain's L1 runs on the rest.
 *                   S7's invalid on_search must fail one of them.
 *   catalog_rejection  the domain's own schema and L1, whichever side sends it: the format
 *                   is the domain's, errors under message or at the top as its spec has them.
 *   A domain/version whose spec lacks an action the GCR flows use (its API path, supported
 *   action or L1) is greyed out on the GCR setup page, as the config service decides from
 *   the deployed spec. The flows that use the action are left out here and the gap reported.
 *
 * Each domain's validators are built once into .local/gcr-validate/<D>@<V>/ from a shallow
 * clone of its release-eks-* branch. Needs the generator's node_modules
 * (automation-api-service-generator) and ajv from automation-db.
 */

const fs = require("fs");
const path = require("path");
const Module = require("module");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const GEN = path.join(ROOT, "automation-api-service-generator");
const FLOWS = path.join(ROOT, "automation-specifications/gcr-flows");
const CACHE = path.join(ROOT, ".local/gcr-validate");
const SPEC_REPO = `${process.env.ONDC_GIT_BASE || "https://github.com/ONDC-Official"}/automation-specifications.git`;

// The L1 code the generator writes imports jsonpath; resolve it from the generator.
process.env.NODE_PATH = [path.join(GEN, "node_modules"), process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
Module._initPaths();

const C = { reset: "\u001b[0m", dim: "\u001b[2m", bold: "\u001b[1m", green: "\u001b[32m", yellow: "\u001b[33m", red: "\u001b[31m" };
const ok = (m) => console.log(`  ${C.green}✓${C.reset} ${m}`);
const note = (m) => console.log(`  ${C.dim}·${C.reset} ${m}`);
const warn = (m) => console.log(`  ${C.yellow}!${C.reset} ${m}`);
const bad = (m) => console.log(`  ${C.red}✗${C.reset} ${m}`);
function die(m) {
	console.error(`\n  ${C.red}✗ ${m}${C.reset}`);
	process.exit(1);
}

function run(cmd, args, { cwd = ROOT } = {}) {
	const r = spawnSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	if (r.error) throw r.error;
	if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited with ${r.status}\n${(r.stderr || r.stdout || "").slice(-2000)}`);
	return r.stdout;
}

// -- validators per domain --------------------------------------------------------------

async function prepare(key, refresh) {
	const dir = path.join(CACHE, key);
	const ready = fs.existsSync(path.join(dir, "l1js/index.js")) && fs.existsSync(path.join(dir, "l0/on_search.json"));
	if (ready && !refresh) return dir;
	const [domain, version] = key.split("@");
	const branch = `release-eks-${domain}-${version}`;
	note(`${key}: building validators from ${branch} (once; about a minute)...`);
	fs.rmSync(dir, { recursive: true, force: true });
	fs.mkdirSync(dir, { recursive: true });
	run("git", ["clone", "--quiet", "--depth", "1", "--branch", branch, SPEC_REPO, path.join(dir, "spec")]);
	run("npx", ["-y", "@ondc/build-tools@latest", "parse", "-i", "config", "-o", path.join(dir, "build.yaml")], { cwd: path.join(dir, "spec") });

	const { ConfigCompiler, SupportedLanguages } = await import(path.join(GEN, "node_modules/ondc-code-generator/dist/index.js"));
	const { loadAndDereferenceYaml } = await import(path.join(GEN, "dist/utils/yaml-utils.js"));
	const buildString = fs.readFileSync(path.join(dir, "build.yaml"), "utf8");
	const parsed = await loadAndDereferenceYaml(buildString);
	const comp = new ConfigCompiler(SupportedLanguages.Typescript);
	await comp.initialize(buildString);
	await comp.generateCode(parsed["x-validations"], "L1", false, path.join(dir, "l1"), true);
	await comp.generateL0Schema(path.join(dir, "l0"), "json", true);
	// tsc reports type errors in the generated code but still emits it.
	spawnSync(process.execPath, [
		path.join(GEN, "node_modules/typescript/bin/tsc"), "--outDir", "l1js", "--module", "commonjs", "--target", "es2020",
		"--esModuleInterop", "--skipLibCheck", "--noEmitOnError", "false", "--strict", "false",
		"--types", "node", "--typeRoots", path.join(GEN, "node_modules/@types"), "l1/index.ts",
	], { cwd: dir, stdio: "ignore" });
	if (!fs.existsSync(path.join(dir, "l1js/index.js"))) throw new Error(`${key}: L1 compilation produced nothing`);
	fs.rmSync(path.join(dir, "spec"), { recursive: true, force: true });
	return dir;
}

function loadAjv() {
	const base = path.join(ROOT, "automation-db/node_modules");
	const Ajv = require(path.join(base, "ajv")).default;
	const addFormats = require(path.join(base, "ajv-formats")).default;
	const ajv = new Ajv({ strict: false, allErrors: true });
	addFormats(ajv);
	return ajv;
}

const builds = new Map();
function readBuild(dir) {
	if (!builds.has(dir)) {
		const yaml = require(path.join(GEN, "node_modules/js-yaml"));
		builds.set(dir, yaml.load(fs.readFileSync(path.join(dir, "build.yaml"), "utf8")));
	}
	return builds.get(dir);
}

// Where the spec puts a catalog_rejection's errors, as the config service reads it from the
// deployed spec: the paths its L1 checks, else its API schema.
function rejectionErrorsAt(dir) {
	const build = readBuild(dir);
	const attrs = [];
	const walk = (node) => {
		if (!node || typeof node !== "object") return;
		if (typeof node.attr === "string") attrs.push(node.attr);
		Object.values(node).forEach(walk);
	};
	walk(build["x-validations"]?._TESTS_?.catalog_rejection);
	if (attrs.some((a) => /^\$\.message\.errors\b/.test(a))) return "message.errors";
	if (attrs.some((a) => /^\$\.errors\b/.test(a))) return "errors";
	const props = build.paths?.["/catalog_rejection"]?.post?.requestBody?.content?.["application/json"]?.schema?.properties ?? {};
	return props.errors && !props.message?.properties?.errors ? "errors" : "message.errors";
}

// The GCR actions the spec lacks: the API path, the supported action or L1 rules (the
// same rule the config service applies to the deployed spec).
function specGaps(dir, actions) {
	const build = readBuild(dir);
	const supported = new Set(Object.values(build["x-supported-actions"]?.supportedActions ?? {}).flat());
	const l1 = build["x-validations"]?._TESTS_ ?? {};
	return actions.filter((api) => !(build.paths?.[`/${api}`] && supported.has(api) && l1[api]?.length));
}

function validators(ajv, dir) {
	const schemas = {};
	const schema = (api) => {
		if (!(api in schemas)) {
			const file = path.join(dir, "l0", `${api}.json`);
			schemas[api] = fs.existsSync(file) ? ajv.compile(JSON.parse(fs.readFileSync(file, "utf8"))) : null;
		}
		return schemas[api];
	};
	const { performL1 } = require(path.join(dir, "l1js/index.js"));
	return { schema, performL1 };
}

// What ONIX's schemavalidator does to a GCR search before validating it (plugins patch).
function relaxGcrSearch(payload) {
	const copy = JSON.parse(JSON.stringify(payload));
	if (copy.context && !("city" in copy.context)) copy.context.city = "*";
	if (copy.message?.intent) delete copy.message.intent.provider;
	return copy;
}

const schemaErrors = (validate, payload) =>
	validate(payload) ? [] : validate.errors.map((e) => `${e.instancePath || "/"} ${e.message}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ""}`);

async function l1Errors(performL1, api, payload) {
	try {
		const out = await performL1(api, payload, { onlyInvalid: true });
		// The description is a markdown heading, then the reason as a list item.
		const reason = (r) => String(r.description || "").split("\n").map((l) => l.replace(/^[-\s]+/, "").trim()).find((l) => l && !l.startsWith("#")) || "";
		return out.filter((r) => !r.valid).map((r) => `${r.testName}: ${reason(r)}`);
	} catch (e) {
		return [`L1 crashed: ${e.message}`];
	}
}

// -- GCR mode of ONIX's L1 step (keep in step with ondc-validator/gcr.go) -----------------

const tagsOf = (payload) => payload?.message?.intent?.tags || [];

// GCR's rules for what GCR adds to a payload, as received.
function gcrL1(api, payload) {
	const errors = [];
	if (api === "search") {
		const tags = tagsOf(payload);
		for (const tag of tags.filter((t) => t.code === "catalog_full")) {
			for (const item of tag.list || []) {
				if (item.code === "auto" && !["true", "false"].includes(item.value)) errors.push("GCR: catalog_full auto must be true or false");
			}
		}
		const features = tags.some((t) => t.code === "bap_features" && (t.list || []).length);
		if (payload.context && !("city" in payload.context) && !features)
			errors.push("GCR: a feature discovery search (no context.city) must carry the bap_features tag");
	}
	return errors;
}

// The copy of a search the domain's L1 sees: a feature discovery search is checked with
// city "*" and without its bap_features, and catalog_full's auto flag is GCR's.
function relaxGcrSearchL1(payload) {
	const copy = JSON.parse(JSON.stringify(payload));
	const featureDiscovery = copy.context && !("city" in copy.context);
	if (featureDiscovery) copy.context.city = "*";
	const intent = copy.message?.intent;
	if (!intent?.tags) return copy;
	intent.tags = intent.tags
		.filter((t) => !(featureDiscovery && t.code === "bap_features"))
		.map((t) => (t.code === "catalog_full" ? { ...t, list: (t.list || []).filter((l) => l.code !== "auto") } : t))
		.filter((t) => t.code !== "catalog_full" || t.list.length);
	if (!intent.tags.length) delete intent.tags;
	return copy;
}

// -- the check ----------------------------------------------------------------------------

async function main() {
	const args = process.argv.slice(2);
	const verbose = args.includes("--verbose");
	const refresh = args.includes("--refresh");
	const { helperLibSource, loadTemplates, samplePayload, SAMPLE_SESSION } = require(path.join(FLOWS, "build.js"));
	const { usecases } = require(path.join(FLOWS, "src/flows.js"));
	const templates = loadTemplates();
	const all = Object.keys(templates).map((k) => k.replace(/^ONDC:/, ""));
	const keys = args.filter((a) => !a.startsWith("--"));
	for (const k of keys) if (!all.includes(k)) die(`no GCR template for ${k} (have: ${all.join(", ")})`);
	const helperLib = helperLibSource();
	const ajv = loadAjv();

	const actions = [...new Set(usecases.flatMap((u) => u.flows.flatMap((f) => f.steps.map((s) => s.api))))];
	let blocking = 0;
	let advisory = 0;
	for (const key of keys.length ? keys : all) {
		const dir = await prepare(key, refresh);
		const { schema, performL1 } = validators(ajv, dir);
		const problems = [];
		const warnings = [];
		const missing = specGaps(dir, actions);
		const skipped = [];
		const session = JSON.parse(JSON.stringify(SAMPLE_SESSION));
		if (!missing.includes("catalog_rejection")) session.gcr.catalogRejectionErrors = rejectionErrorsAt(dir);
		for (const { usecase, flows } of usecases) {
			for (const flow of flows) {
				if (flow.steps.some((s) => missing.includes(s.api))) {
					skipped.push(flow.case);
					continue;
				}
				for (const step of flow.steps) {
					const generate = new Function(`${helperLib}\n${step.generate}\nreturn generate;`)();
					const payload = await generate(samplePayload(`ONDC:${key}`, step), JSON.parse(JSON.stringify(session)));
					const fromGcr = (usecase === "GCR_SELLER") === (step.owner === "BAP");
					const label = `${flow.id.replace(/^GCR_/, "").split("_")[0]} ${step.action_id}`;
					const validate = schema(step.api);
					if (!validate) {
						problems.push(`${label}: no ${step.api} schema in this domain`);
						continue;
					}
					const schemaFound = schemaErrors(validate, step.api === "search" ? relaxGcrSearch(payload) : payload);
					// L1 runs on the NP's calls, buyer or seller, as ONIX's GCR mode does it. For
					// GCR's own calls it is advice; the index lists provider IDs only (GCR's
					// paginated format), so it never passes a domain's full-catalogue L1 and is
					// left out.
					const index = step.action_id.includes("index");
					// catalog_rejection is the domain's format whoever sends it, so its L1 counts both ways
					const strict = !fromGcr || step.api === "catalog_rejection";
					let l1Found = [];
					if (step.api === "catalog_rejection") l1Found = await l1Errors(performL1, step.api, payload);
					else if (!fromGcr) {
						const domainCopy = step.api === "search" ? relaxGcrSearchL1(payload) : payload;
						l1Found = [...gcrL1(step.api, payload), ...(await l1Errors(performL1, step.api, domainCopy))];
					} else if (!index) l1Found = await l1Errors(performL1, step.api, payload);
					const show = (list) => (verbose ? list : list.slice(0, 1).concat(list.length > 1 ? [`... ${list.length - 1} more`] : []));
					if (step.expectNack) {
						if (!schemaFound.length && !l1Found.length) problems.push(`${label}: meant to be invalid, but passes schema and L1`);
						continue;
					}
					if (schemaFound.length) problems.push(...show(schemaFound).map((e) => `${label}: schema ${e}`));
					if (l1Found.length) (strict ? problems : warnings).push(...show(l1Found).map((e) => `${label}: L1 ${e}`));
				}
			}
		}
		const unique = (list) => [...new Set(list)];
		const gaps = missing.length
			? `  ${C.yellow}greyed out in GCR: its spec has no ${missing.join(", ")} (${skipped.join(" ")} not checked)${C.reset}`
			: "";
		if (!problems.length) ok(`${key}${warnings.length ? `  ${C.dim}(${unique(warnings).length} L1 notes on GCR's own calls)${C.reset}` : ""}${gaps}`);
		else bad(`${key}: ${unique(problems).length} problems${gaps}`);
		for (const p of unique(problems)) console.log(`      ${C.red}${p}${C.reset}`);
		if (verbose || problems.length) for (const w of unique(warnings)) console.log(`      ${C.yellow}${w}${C.reset}`);
		blocking += unique(problems).length;
		advisory += unique(warnings).length;
	}
	console.log();
	if (blocking) die(`${blocking} problems (${advisory} L1 notes on GCR's own calls)`);
	ok(`all clear (${advisory} L1 notes on GCR's own calls)`);
}

main().catch((e) => die(e.stack || e.message));
