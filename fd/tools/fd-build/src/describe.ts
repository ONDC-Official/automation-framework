/**
 * The parts of FD's build that describe the protocol for the website (its Developer Guide and
 * Protocol Playground read them for every domain), generated from the protocol and the flows, so
 * they always say what the protocol says:
 *
 *   attributes/<USECASE>.yaml   x-attributes: every field of every action's message, with whether
 *                               it is required, an example (usage), its description (info), who
 *                               sends it (owner), its type and its allowed values. From the schema
 *                               bundle generated from the protocol; examples from the templates.
 *                               A GET read has no body: its entry is its answer.
 *   actions/index.yaml          x-supported-actions: apiProperties from the protocol (a callback's
 *                               request is its async predecessor); supportedActions, which action
 *                               may follow which, from the journeys FD's flows describe plus every
 *                               request → its callback. FD is state-driven: the issuer's state rules
 *                               decide what is allowed, so this graph is the described journeys, not
 *                               a gate.
 *
 * `npm run fd:describe` writes them into fd/spec; `--check` (in verify) fails when they are stale.
 * They are generated: change the protocol (spec/src) or the flows, then run fd:describe.
 */
import type { Route } from "@ondc-fd/fd-routes";
import type { SchemaBundle } from "@ondc-fd/fd-schemas";
import type { Templates } from "@ondc-fd/fd-templates";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

/** A route's sender or receiver as the workbench names the sides. */
const SIDE: Record<string, string> = { INVESTOR_APP: "BAP", DEPOSIT_ISSUER: "BPP", INDEX: "INDEX" };

const MAX_DEPTH = 12;

/**
 * A field's description as a Developer Guide row shows it: its first sentence (the protocol's
 * descriptions run to paragraphs, repeated wherever a shared object appears; the full text is in the
 * protocol and its docs).
 */
export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const m = flat.match(/^(.{20,}?[.!?])(\s|$)/);
  const first = m ? m[1]! : flat;
  return first.length > 240 ? `${first.slice(0, 237).replace(/\s+\S*$/, "")}…` : first;
}

/** A schema with its $ref and composition (allOf, oneOf, anyOf) folded into one view. */
interface Folded {
  type?: string;
  description?: string;
  enum?: unknown[];
  properties: Record<string, Obj>;
  required: Set<string>;
  items?: Obj;
}

function fold(bundle: SchemaBundle, schema: unknown, seen: Set<string>): Folded {
  const out: Folded = { properties: {}, required: new Set() };
  const visit = (s: unknown, requiredToo: boolean) => {
    if (!isObj(s)) return;
    if (typeof s["$ref"] === "string") {
      const name = s["$ref"].replace(/^#\/\$defs\//, "");
      if (!out.description && typeof s["description"] === "string") out.description = s["description"];
      if (seen.has(name)) return;
      const defs = (bundle as unknown as { $defs: Record<string, unknown> }).$defs;
      visit(defs[name], requiredToo);
      return;
    }
    if (!out.description && typeof s["description"] === "string") out.description = s["description"];
    if (!out.type && typeof s["type"] === "string") out.type = s["type"];
    if (!out.type && Array.isArray(s["type"])) out.type = (s["type"] as string[]).filter((t) => t !== "null").join("|");
    if (!out.enum && Array.isArray(s["enum"])) out.enum = s["enum"];
    if (!out.enum && s["const"] !== undefined) out.enum = [s["const"]];
    if (isObj(s["properties"])) for (const [k, v] of Object.entries(s["properties"])) out.properties[k] ??= v as Obj;
    if (requiredToo && Array.isArray(s["required"])) for (const r of s["required"]) out.required.add(String(r));
    if (!out.items && isObj(s["items"])) out.items = s["items"];
    for (const part of (s["allOf"] as unknown[] | undefined) ?? []) visit(part, requiredToo);
    // A field one alternative needs is not needed by every message: oneOf/anyOf add fields, never `required`.
    for (const part of [...((s["oneOf"] as unknown[] | undefined) ?? []), ...((s["anyOf"] as unknown[] | undefined) ?? [])]) visit(part, false);
  };
  visit(schema, true);
  if (!out.type && Object.keys(out.properties).length) out.type = "object";
  return out;
}

/** The refs a schema names directly, so a recursive structure is described once. */
function refsOf(schema: unknown): string[] {
  if (!isObj(schema)) return [];
  return typeof schema["$ref"] === "string" ? [schema["$ref"].replace(/^#\/\$defs\//, "")] : [];
}

function describeNode(bundle: SchemaBundle, schema: unknown, example: unknown, required: boolean, owner: string, seen: Set<string>, depth: number): Obj {
  const f = fold(bundle, schema, seen);
  const isArray = f.type === "array";
  const element = isArray && f.items ? fold(bundle, f.items, seen) : undefined;
  const values = element?.enum ?? f.enum;
  const usage = example === undefined || isObj(example) || Array.isArray(example) ? (values?.length === 1 ? String(values[0]) : "") : String(example);
  const node: Obj = {
    _description: {
      required,
      usage,
      info: firstSentence(f.description ?? element?.description ?? ""),
      owner,
      type: isArray ? `array${element?.type ? ` of ${element.type}` : ""}` : (f.type ?? "unknown"),
      ...(values && values.length > 1 ? { enums: values.map((v) => ({ code: String(v), description: "-", reference: "-" })) } : {}),
    },
  };
  if (depth >= MAX_DEPTH) return node;
  const children = isArray ? element : f;
  const childExample = isArray ? (Array.isArray(example) ? example[0] : undefined) : example;
  const nextSeen = new Set([...seen, ...refsOf(schema), ...(isArray && f.items ? refsOf(f.items) : [])]);
  for (const [k, v] of Object.entries(children?.properties ?? {})) {
    node[k] = describeNode(bundle, v, isObj(childExample) ? childExample[k] : undefined, children!.required.has(k), owner, nextSeen, depth + 1);
  }
  return node;
}

/** x-attributes for the use case: one entry per action. */
export function attributeSet(bundle: SchemaBundle, routes: Route[], templates: Templates, usecase: string): Obj {
  const set: Obj = {};
  for (const r of [...routes].sort((a, b) => a.action.localeCompare(b.action))) {
    const t = templates.templates[r.action];
    const actions = (bundle as unknown as { actions: Record<string, { request?: unknown; response?: unknown }> }).actions;
    const a = actions[r.action];
    if (a?.request !== undefined) set[r.action] = strip(describeNode(bundle, a.request, t?.request?.body, true, SIDE[r.sender] ?? r.sender, new Set(), 0));
    else if (a?.response !== undefined) set[r.action] = strip(describeNode(bundle, a.response, t?.response?.body, true, SIDE[r.receiver] ?? r.receiver, new Set(), 0));
  }
  return { meta: { use_case_id: usecase }, attribute_set: set };
}

/** The message itself has no description of its own worth a row: keep its fields only. */
function strip(node: Obj): Obj {
  const { _description: _ignored, ...fields } = node;
  void _ignored;
  return fields;
}

/**
 * The same object for every subtree that is the same (the protocol repeats its shared objects in
 * many messages), so the YAML file writes each once with an anchor; readers expand it back.
 */
export function shareRepeats<T>(value: T, seen = new Map<string, unknown>()): T {
  if (!isObj(value)) return value;
  const out: Obj = {};
  for (const [k, v] of Object.entries(value)) out[k] = shareRepeats(v, seen);
  const key = JSON.stringify(out);
  if (key.length < 200) return out as T;
  const hit = seen.get(key);
  if (hit) return hit as T;
  seen.set(key, out);
  return out as T;
}

/** x-supported-actions: the flows' journeys plus every request → its callback; apiProperties from the protocol. */
export function supportedActions(routes: Route[], flows: { api: string }[][]): { supportedActions: Record<string, string[]>; apiProperties: Record<string, { async_predecessor: string | null; transaction_partner: string[] }> } {
  const next = new Map<string, Set<string>>();
  const add = (from: string, to: string) => {
    if (!next.has(from)) next.set(from, new Set());
    next.get(from)!.add(to);
  };
  for (const steps of flows) {
    if (steps[0]) add("null", steps[0].api);
    for (let i = 1; i < steps.length; i++) add(steps[i - 1]!.api, steps[i]!.api);
  }
  for (const r of routes) if (r.callback) add(r.action, r.callback);
  const actions = [...new Set(routes.map((r) => r.action))].sort();
  const supported: Record<string, string[]> = { null: [...(next.get("null") ?? [])].sort() };
  for (const a of actions) supported[a] = [...(next.get(a) ?? [])].sort();
  const requestOf = new Map(routes.filter((r) => r.callback).map((r) => [r.callback!, r.action]));
  const apiProperties = Object.fromEntries(actions.map((a) => [a, requestOf.has(a) ? { async_predecessor: requestOf.get(a)!, transaction_partner: [requestOf.get(a)!] } : { async_predecessor: null, transaction_partner: [] }]));
  return { supportedActions: supported, apiProperties };
}

// ── x-validations: FD's L1 rules, in the JVAL vocabulary every domain's build uses ──────────────

/** One JVAL test: a leaf with an expression over its variables, or a group of tests. */
export interface JvalTest {
  _NAME_: string;
  _RETURN_: string | JvalTest[];
  _CONTINUE_?: string;
  [variable: string]: unknown;
}

const nameOf = (prefix: string, path: string) => `${prefix}_${path.replace(/^\$\./, "").replace(/\[\*\]/g, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase()}`;

/**
 * The L1 rules of one action's message, from its schema: every required field present (skipped when
 * an optional parent is absent), every enumerated field within its values, every patterned field
 * following its pattern; and the context naming this domain, version and action.
 */
function actionTests(bundle: SchemaBundle, schema: unknown, action: string, domain: string, version: string): JvalTest[] {
  const required: JvalTest[] = [];
  const enums: JvalTest[] = [];
  const formats: JvalTest[] = [];
  const names = new Set<string>();
  const unique = (n: string) => {
    let name = n;
    for (let i = 2; names.has(name); i++) name = `${n}_${i}`;
    names.add(name);
    return name;
  };
  /** Skip a required field when its optional parent is absent, or the array it is in has no elements. */
  const skipUnless = (optionalParent: string | undefined, element: string | undefined): Obj => {
    const vars: Obj = {};
    const when: string[] = [];
    if (optionalParent) {
      vars["parent"] = optionalParent;
      when.push("!(parent are present)");
    }
    if (element && element !== optionalParent) {
      vars["element"] = element;
      when.push("!(element are present)");
    }
    return when.length ? { ...vars, _CONTINUE_: when.join(" || ") } : {};
  };
  const walk = (s: unknown, path: string, optionalParent: string | undefined, seen: Set<string>, depth: number, element?: string) => {
    const f = fold(bundle, s, seen);
    for (const [k, v] of Object.entries(f.properties)) {
      const attr = `${path}.${k}`;
      const child = fold(bundle, v, seen);
      const isArray = child.type === "array";
      const itemFold = isArray && child.items ? fold(bundle, child.items, seen) : undefined;
      if (f.required.has(k)) {
        required.push({ _NAME_: unique(nameOf("REQUIRED", attr)), attr, ...skipUnless(optionalParent, element), _RETURN_: "attr are present" });
      }
      const values = (itemFold ?? child).enum;
      if (values && values.length) enums.push({ _NAME_: unique(nameOf("VALID", attr)), attr: isArray ? `${attr}[*]` : attr, enumList: values, _CONTINUE_: "!(attr are present)", _RETURN_: "attr all in enumList" });
      const pattern = patternOf(bundle, isArray && child.items ? child.items : v, seen);
      if (pattern) formats.push({ _NAME_: unique(nameOf("FORMAT", attr)), attr: isArray ? `${attr}[*]` : attr, reg: [pattern], _CONTINUE_: "!(attr are present)", _RETURN_: "attr follow regex reg" });
      if (depth >= MAX_DEPTH) continue;
      // Refs of the ancestors only: a recursive structure stops, a referenced object is still read.
      const ancestors = new Set([...seen, ...refsOf(s)]);
      const childOptional = f.required.has(k) ? optionalParent : attr;
      if (isArray && child.items && itemFold && Object.keys(itemFold.properties).length) walk(child.items, `${attr}[*]`, childOptional, new Set([...ancestors, ...refsOf(v)]), depth + 1, `${attr}[*]`);
      else if (!isArray && Object.keys(child.properties).length) walk(v, attr, childOptional, ancestors, depth + 1, element);
    }
  };
  walk(schema, "$", undefined, new Set(), 0);
  const context: JvalTest = {
    _NAME_: `${action.toUpperCase()}_CONTEXT`,
    _RETURN_: [
      { _NAME_: "CONTEXT_DOMAIN", attr: "$.context.domain", enumList: [domain], _RETURN_: "attr all in enumList" },
      { _NAME_: "CONTEXT_VERSION", attr: "$.context.version", enumList: [version], _RETURN_: "attr all in enumList" },
      { _NAME_: "CONTEXT_ACTION", attr: "$.context.action", enumList: [action], _RETURN_: "attr all in enumList" },
    ],
  };
  const group = (suffix: string, tests: JvalTest[]): JvalTest[] => (tests.length ? [{ _NAME_: `${action.toUpperCase()}_${suffix}`, _RETURN_: tests }] : []);
  return [context, ...group("REQUIRED", required), ...group("ENUMS", enums), ...group("FORMATS", formats)];
}

/** A field's `pattern`, through its $ref and allOf. */
function patternOf(bundle: SchemaBundle, s: unknown, seen: Set<string>): string | undefined {
  if (!isObj(s)) return undefined;
  if (typeof s["pattern"] === "string") return s["pattern"];
  if (typeof s["$ref"] === "string") {
    const name = s["$ref"].replace(/^#\/\$defs\//, "");
    if (seen.has(name)) return undefined;
    return patternOf(bundle, (bundle as unknown as { $defs: Record<string, unknown> }).$defs[name], new Set([...seen, name]));
  }
  for (const part of (s["allOf"] as unknown[] | undefined) ?? []) {
    const p = patternOf(bundle, part, seen);
    if (p) return p;
  }
  return undefined;
}

/** x-validations: FD's L1 rules per action (a GET read has no body, so no rules). */
export function validationTests(bundle: SchemaBundle, routes: Route[], domain: string, version: string): { _TESTS_: Record<string, JvalTest[]>; _SESSION_DATA_: Record<string, Obj> } {
  const tests: Record<string, JvalTest[]> = {};
  const session: Record<string, Obj> = {};
  const actions = (bundle as unknown as { actions: Record<string, { request?: unknown }> }).actions;
  for (const r of [...routes].sort((a, b) => a.action.localeCompare(b.action))) {
    const request = actions[r.action]?.request;
    tests[r.action] = request === undefined ? [] : actionTests(bundle, request, r.action, domain, version);
    session[r.action] = {};
  }
  return { _TESTS_: tests, _SESSION_DATA_: session };
}
