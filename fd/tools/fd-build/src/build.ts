/**
 * FD's build: fd/spec (the protocol, the flows, the docs) → the build automation-db keeps for every
 * domain, so the config service serves FD's flows like any domain's. FD's counterpart of
 * @ondc/build-tools, which only understands Beckn domains.
 *
 * The build has the parts every domain's build has (BuildConfig in @ondc/build-tools):
 *   info, paths, components     the FD spec; callbacks and webhooks become `/<action>` POST paths
 *                               marked x-fd-kind (request / callback / webhook)
 *   x-flows                     each flow: steps with action ids, owners and responseFor worked out
 *                               from the route table; the flow's role(s) as tags; a step's
 *                               directive as mock.defaultPayload.fdScenario, with the spec's worked
 *                               example as the rest of defaultPayload (or, for an action the spec
 *                               gives no example, its generated template)
 *   x-supported-actions         permissive: FD journeys are state machines the FD workbench checks
 *   x-validations, x-errorcodes, x-attributes, x-docs
 *
 * Flows are checked against the route table (generated from the same spec) before anything is built.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { parse } from "yaml";
import type { Route } from "@ondc-fd/fd-routes";
import type { Templates } from "@ondc-fd/fd-templates";

export const ROLE_TAG = { INVESTOR_APP: "INVESTOR-UNDER-TEST", DEPOSIT_ISSUER: "ISSUER-UNDER-TEST" } as const;
type UnderTest = keyof typeof ROLE_TAG;

/** The directives a flow step may carry, and what each needs (the vocabulary of fd-protocol's to_pwb.py). */
const DIRECTIVES: Record<string, (v: unknown, r: Route) => string | undefined> = {
  retry: (v, r) => (v !== true ? "retry must be true" : r.kind !== "operation" ? "retry (a byte-identical replay) applies to a request" : undefined),
  staleVersion: (v, r) => (v !== true ? "staleVersion must be true" : r.kind !== "operation" ? "staleVersion applies to a request" : undefined),
  wrongDigest: (v, r) => (v !== true ? "wrongDigest must be true" : r.kind !== "operation" ? "wrongDigest applies to a request" : undefined),
  mutate: (v) => (!Array.isArray(v) || !v.every((m) => typeof m === "string" && /^\$\.[^=]+=.+$/.test(m)) ? 'mutate is a list of "$.path=<json value>"' : undefined),
  expectError: (v) => (typeof v !== "string" || !/^FD-[A-Z]+-\d{4}$/.test(v) ? "expectError is an FD error code" : undefined),
  deliveries: (v, r) => (!Number.isInteger(v) || (v as number) < 2 ? "deliveries is a whole number of at least 2" : r.kind !== "webhook" ? "deliveries applies to a webhook" : undefined),
  staleSnapshot: (v, r) => (v !== true ? "staleSnapshot must be true" : r.kind !== "callback" ? "staleSnapshot applies to a callback" : undefined),
  userInputs: (v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return "userInputs is a mapping";
    const known: Record<string, (x: unknown) => boolean> = { requote: (x) => x === true, isCorrection: (x) => x === true, state: (x) => typeof x === "string", refundState: (x) => typeof x === "string", purpose: (x) => typeof x === "string" };
    for (const [k, x] of Object.entries(v)) if (!known[k]?.(x)) return `userInputs.${k} is not a known input or has the wrong type`;
    return undefined;
  },
};

// FD steps are built by the FD workbench, not by these scripts; the build format requires them.
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const GENERATE = b64("async function generate(defaultPayload, sessionData) {\n  // FD: the FD workbench builds this step's message.\n  return defaultPayload;\n}\n");
const VALIDATE = b64('function validate(targetPayload, sessionData) {\n  return { valid: true, code: 200, description: "checked by the FD workbench" };\n}\n');
const REQUIREMENTS = b64('function meetsRequirements(sessionData) {\n  return { valid: true, code: 200, description: "checked by the FD workbench" };\n}\n');

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const METHODS = ["get", "post", "put", "patch", "delete"];

export interface DomainIndex {
  domain: string;
  version: string;
  title: string;
  description: string;
  usecases: string[];
  reporting: boolean;
  spec: string;
  flows: string;
  docs: string;
  changelog?: string;
}

export interface FlowFile {
  meta: { domain: string; version: string; flowId: string; usecase: string; description: string; underTest: UnderTest[]; tags?: string[] };
  steps: { api: string; description: string; scenario?: Obj }[];
}

export class BuildError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`${problems.length} problem(s):\n${problems.map((p) => `  ${p}`).join("\n")}`);
    this.problems = problems;
  }
}

const readYaml = (path: string): unknown => parse(readFileSync(path, "utf8"));

/** Callbacks and webhooks flattened to `/<action>` POST paths, every operation marked with its x-fd-kind. */
export function flattenPaths(spec: Obj): Obj {
  const paths: Obj = {};
  for (const [path, item0] of Object.entries(spec["paths"] as Obj)) {
    const item = structuredClone(item0) as Obj;
    for (const m of METHODS) {
      const op = item[m];
      if (!isObj(op)) continue;
      op["x-fd-kind"] = "request";
      const callbacks = (op["callbacks"] as Obj | undefined) ?? {};
      delete op["callbacks"];
      for (const [name, cbItem] of Object.entries(callbacks)) {
        for (const pathItem of Object.values(cbItem as Obj)) {
          const cb = structuredClone(((pathItem as Obj)["post"] as Obj | undefined) ?? {});
          const action = (cb["x-fd-action"] as string | undefined) ?? name;
          Object.assign(cb, { "x-fd-kind": "callback", "x-fd-in-reply-to": op["x-fd-action"] });
          op["x-fd-callback"] = action;
          paths[`/${action}`] = { post: cb };
        }
      }
    }
    paths[path] = item;
  }
  for (const [name, item] of Object.entries((spec["webhooks"] as Obj | undefined) ?? {})) {
    const op = structuredClone(((item as Obj)["post"] as Obj | undefined) ?? {});
    const action = (op["x-fd-action"] as string | undefined) ?? name;
    op["x-fd-kind"] = "webhook";
    paths[`/${action}`] = { post: op };
  }
  return paths;
}

/** The first worked example of an operation's request body, $refs resolved. */
function exampleOf(spec: Obj, op: Obj): Obj {
  const comps = spec["components"] as Obj;
  let body = (op["requestBody"] as Obj | undefined) ?? {};
  if (typeof body["$ref"] === "string") body = (comps["requestBodies"] as Obj)[(body["$ref"] as string).split("/").pop()!] as Obj;
  const content = (((body["content"] as Obj | undefined) ?? {})["application/json"] as Obj | undefined) ?? {};
  for (let ex of Object.values((content["examples"] as Obj | undefined) ?? {})) {
    if (isObj(ex) && typeof ex["$ref"] === "string") ex = (comps["examples"] as Obj)[(ex["$ref"] as string).split("/").pop()!];
    if (isObj(ex) && "value" in ex) return structuredClone(ex["value"]) as Obj;
  }
  return {};
}

function opsByAction(paths: Obj): Map<string, Obj> {
  const out = new Map<string, Obj>();
  for (const item of Object.values(paths)) for (const m of METHODS) {
    const op = (item as Obj)[m];
    if (isObj(op) && typeof op["x-fd-action"] === "string") out.set(op["x-fd-action"], op);
  }
  return out;
}

function readDocs(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith(".md")) out[relative(dir, p).replace(/\.md$/, "")] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

/** The build of `specDir` (fd/spec), checked against `routes` (the route table of the same spec). */
export function buildFd(specDir: string, routes: Route[], templates?: Templates): { build: Obj; flows: number; steps: number } {
  const problems: string[] = [];
  const index = readYaml(join(specDir, "index.yaml")) as DomainIndex;
  const spec = readYaml(join(specDir, index.spec)) as Obj;
  const paths = flattenPaths(spec);
  const ops = opsByAction(paths);
  const byAction = new Map(routes.map((r) => [r.action, r]));
  const requestOf = new Map(routes.filter((r) => r.callback).map((r) => [r.callback!, r.action]));

  // Flows.
  const flowsIndexPath = join(specDir, index.flows);
  const flowsIndex = readYaml(flowsIndexPath) as { flows: { id: string; config: string }[] };
  const seenIds = new Set<string>();
  let stepCount = 0;
  const flows = flowsIndex.flows.map(({ id, config }) => {
    const where = `flows/${config.replace(/^\.\//, "")}`;
    const p = (msg: string) => problems.push(`${where}: ${msg}`);
    if (seenIds.has(id)) p(`flow id ${id} is listed twice`);
    seenIds.add(id);
    const f = readYaml(join(dirname(flowsIndexPath), config)) as FlowFile;
    const m = f.meta;
    if (m.flowId !== id) p(`meta.flowId ${m.flowId} is not the listed id ${id}`);
    if (basename(config, ".yaml") !== id) p(`the file is not named after the flow id ${id}`);
    if (m.domain !== index.domain || m.version !== index.version) p(`meta.domain/version ${m.domain} ${m.version} is not ${index.domain} ${index.version}`);
    if (!index.usecases.includes(m.usecase)) p(`meta.usecase ${m.usecase} is not one of ${index.usecases.join(", ")}`);
    if (!m.description) p("meta.description is empty");
    if (!Array.isArray(m.underTest) || m.underTest.length === 0 || !m.underTest.every((u) => u in ROLE_TAG)) p("meta.underTest lists INVESTOR_APP and/or DEPOSIT_ISSUER");
    const seen = new Map<string, number>();
    const lastId = new Map<string, string>();
    const steps = (f.steps ?? []).map((s, i) => {
      const at = `step ${i + 1} (${s.api})`;
      const r = byAction.get(s.api);
      if (!r) {
        p(`${at}: ${s.api} is not an FD action`);
        return undefined;
      }
      if (!s.description) p(`${at}: description is empty`);
      const n = (seen.get(s.api) ?? 0) + 1;
      seen.set(s.api, n);
      const actionId = `${s.api}_${n}`;
      let responseFor: string | null = null;
      if (r.kind === "callback") {
        const req = requestOf.get(s.api);
        responseFor = req ? (lastId.get(req) ?? null) : null;
        if (!responseFor) p(`${at}: the callback comes before any ${req ?? "request"} step`);
      }
      for (const [k, v] of Object.entries(s.scenario ?? {})) {
        const check = DIRECTIVES[k];
        const msg = check ? check(v, r) : `unknown directive ${k} (known: ${Object.keys(DIRECTIVES).join(", ")})`;
        if (msg) p(`${at}: ${msg}`);
      }
      lastId.set(s.api, actionId);
      const op = ops.get(s.api);
      let defaultPayload = op ? exampleOf(spec, op) : {};
      if (Object.keys(defaultPayload).length === 0 && templates?.templates[s.api]?.request?.body) defaultPayload = structuredClone(templates.templates[s.api]!.request!.body) as Obj;
      if (s.scenario) defaultPayload["fdScenario"] = structuredClone(s.scenario);
      return { api: s.api, action_id: actionId, owner: r.sender === "DEPOSIT_ISSUER" ? "BPP" : "BAP", responseFor, unsolicited: false, description: s.description, mock: { generate: GENERATE, validate: VALIDATE, requirements: REQUIREMENTS, defaultPayload, saveData: {}, inputs: {} } };
    });
    if (steps.length === 0) p("the flow has no steps");
    stepCount += steps.length;
    return {
      type: "playground",
      id,
      usecase: m.usecase,
      tags: [...(m.tags ?? []), ...m.underTest.map((u) => ROLE_TAG[u])],
      description: m.description,
      config: { meta: { domain: m.domain, version: m.version, flowId: id, description: m.description, use_case_id: m.usecase }, transaction_data: { transaction_id: "00000000-0000-4000-8000-000000000000", latest_timestamp: "1970-01-01T00:00:00.000Z" }, steps: steps.filter(Boolean), transaction_history: [], validationLib: "", helperLib: "" },
    };
  });
  if (problems.length) throw new BuildError(problems);

  // The rest of the build.
  const actions = [...ops.keys()].sort();
  const callbacks = new Map(routes.filter((r) => r.kind === "callback").map((r) => [r.action, requestOf.get(r.action)!]));
  const requestsAndWebhooks = routes.filter((r) => r.kind !== "callback").map((r) => r.action).sort();
  const supported: Obj = { null: requestsAndWebhooks };
  for (const a of actions) supported[a] = actions;
  const apiProperties: Obj = Object.fromEntries(actions.map((a) => [a, callbacks.has(a) ? { async_predecessor: callbacks.get(a)!, transaction_partner: [callbacks.get(a)!] } : { async_predecessor: null, transaction_partner: [] }]));
  const catalogue = ((((spec["components"] as Obj)["schemas"] as Obj)["Error"] as Obj)["x-fd-error-codes"] as Obj | undefined) ?? {};
  const docs = readDocs(join(specDir, index.docs));
  if (index.changelog) for (const [k, v] of Object.entries(readDocs(join(specDir, index.changelog)))) docs[`changelog/${k}`] = v;

  const build: Obj = {
    openapi: spec["openapi"],
    info: { title: index.title, domain: index.domain, description: index.description, version: index.version, "x-usecases": index.usecases, "x-reporting": index.reporting },
    security: spec["security"] ?? [],
    paths,
    components: spec["components"],
    "x-attributes": [],
    "x-validations": { _TESTS_: Object.fromEntries(actions.map((a) => [a, []])), _SESSION_DATA_: Object.fromEntries(actions.map((a) => [a, {}])) },
    "x-errorcodes": { code: Object.keys(catalogue).sort().map((code) => ({ code, Event: String((catalogue[code] as Obj)["reason"] ?? ""), Description: String((catalogue[code] as Obj)["meaning"] ?? ""), From: String((catalogue[code] as Obj)["class"] ?? "") })) },
    "x-supported-actions": { supportedActions: supported, apiProperties },
    "x-flows": flows,
    "x-docs": docs,
  };
  return { build, flows: flows.length, steps: stepCount };
}
