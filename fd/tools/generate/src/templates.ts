import type { JsonObject, LoadedSpec } from "@ondc-fd/fd-spec";
import { getAt } from "@ondc-fd/fd-spec";
import type { RouteTable } from "@ondc-fd/fd-routes";
import type { SchemaBundle } from "@ondc-fd/fd-schemas";
import { FdValidator } from "@ondc-fd/fd-schemas";
import { GenerateError } from "./errors-util.ts";

export const TEMPLATES_FORMAT = "fd-templates/1";

/**
 * A body the playground can send or answer with, for every action:
 *
 *   request   every POST — operations, callbacks and webhooks
 *   response  every SYNC operation's business answer
 *
 * In order of preference, a template is:
 *   1. the action's own worked example;
 *   2. a worked example of the same (shared) body under another action, with `context.action`
 *      and the envelope's mode, role and reply linkage set for this action;
 *   3. assembled from the schema, re-using sub-objects harvested from the worked examples
 *      wherever a schema slot has one.
 * Every template validates against the schema bundle, or generation fails.
 */
export interface Template {
  body: unknown;
  /** `example:<Name>` · `example:<Name> as <action>` · `assembled`. */
  source: string;
}

export interface Templates {
  format: typeof TEMPLATES_FORMAT;
  spec: { version: string; sha256: string };
  templates: { [action: string]: { request?: Template; response?: Template } };
}

/**
 * One sample per `pattern` in the spec, used only where no harvested value fits. A test
 * checks each sample against its pattern; a pattern with no sample fails generation.
 */
export const PATTERN_SAMPLES: Record<string, string> = {
  "^[A-Z]{4}0[A-Z0-9]{6}$": "EXMP0000123",
  "^[1-9][0-9]{5}$": "600034",
  "^\\+[0-9]{1,3}-[0-9]{6,14}$": "+91-9876543210",
  "^[a-z][a-z0-9_]*$": "example_action",
  "^https://": "https://fd.example.in/fd/v0.1",
  "^P(?!$)(\\d+Y)?(\\d+M)?(\\d+W)?(\\d+D)?(T(?=\\d)(\\d+H)?(\\d+M)?(\\d+(\\.\\d+)?S)?)?$": "PT30S",
  "^\\d+(\\.\\d+)+$": "0.1.4",
  "^FD-[A-Z]+-[0-9]{4}$": "FD-TECHNICAL-9101",
  "^[A-Z][A-Za-z0-9]*\\.[a-z][A-Za-z0-9]*$": "Address.line1",
  "^[0-9]{5}$": "10001",
  "^-?[0-9]+(\\.[0-9]+)?$": "10000.00",
  "^([01][0-9]|2[0-3]):[0-5][0-9]$": "15:00",
  "^[^|]+\\|[^|]+\\|ed25519$": "fd.example.in|k1|ed25519",
  "^[0-9]{4}-[0-9]{2}$": "2026-27",
};

const FORMAT_SAMPLES: Record<string, string> = {
  "date-time": "2026-09-17T10:00:00.000+05:30",
  date: "2026-09-17",
  uuid: "00000000-0000-4000-8000-000000000000",
  uri: "https://fd.example.in/fd/v0.1/resource",
  hostname: "fd.example.in",
  email: "investor@example.in",
};

type Obj = { [k: string]: unknown };
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const clone = <T>(v: T): T => structuredClone(v);

function mergeInto(target: unknown, source: unknown): unknown {
  if (isObj(target) && isObj(source)) {
    for (const [k, v] of Object.entries(source)) target[k] = k in target ? mergeInto(target[k], v) : clone(v);
    return target;
  }
  return target === undefined ? clone(source) : target;
}

const DEF = "#/$defs/";
const MAX_DEPTH = 14;

/** Walks the bundle by JSON Pointer, so every partial result can be validated where it sits. */
class Assembler {
  readonly harvested = new Map<string, unknown>();
  private readonly bundle: SchemaBundle;
  private readonly validator: FdValidator;

  constructor(bundle: SchemaBundle, validator: FdValidator) {
    this.bundle = bundle;
    this.validator = validator;
  }

  node(ptr: string): Obj {
    const n = getAt(this.bundle as unknown as JsonObject, ptr);
    if (!isObj(n)) throw new GenerateError(`no schema at ${ptr}`);
    return n;
  }

  valid(ptr: string, value: unknown): boolean {
    return this.validator.validateAt(ptr, value).valid;
  }

  /** Records, for every `$defs` schema a worked example passes through, the first instance that validates. */
  harvest(ptr: string, value: unknown, depth = 0): void {
    if (depth > MAX_DEPTH || value === undefined) return;
    const n = this.node(ptr);
    const ref = typeof n["$ref"] === "string" ? (n["$ref"] as string) : undefined;
    if (ref?.startsWith(DEF)) {
      const name = ref.slice(DEF.length);
      const defPtr = `/$defs/${name}`;
      // The fullest valid instance wins (ties: the first seen), so a broadcast query's context,
      // which rightly has no bpp_id, does not stand in for every context.
      const size = JSON.stringify(value).length;
      const held = this.harvested.get(name);
      if ((held === undefined || size > JSON.stringify(held).length) && this.valid(defPtr, value)) this.harvested.set(name, this.project(defPtr, clone(value)));
      this.harvest(defPtr, value, depth + 1);
    }
    for (const key of ["allOf"] as const) {
      const list = n[key];
      if (Array.isArray(list)) list.forEach((_, i) => this.harvest(`${ptr}/${key}/${i}`, value, depth + 1));
    }
    for (const key of ["oneOf", "anyOf"] as const) {
      const list = n[key];
      if (Array.isArray(list)) list.forEach((_, i) => this.valid(`${ptr}/${key}/${i}`, value) && this.harvest(`${ptr}/${key}/${i}`, value, depth + 1));
    }
    if (isObj(n["then"]) && isObj(n["if"]) && this.valid(`${ptr}/if`, value)) this.harvest(`${ptr}/then`, value, depth + 1);
    if (isObj(value) && isObj(n["properties"])) {
      for (const [k, v] of Object.entries(value)) if (k in (n["properties"] as Obj)) this.harvest(`${ptr}/properties/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, v, depth + 1);
    }
    if (Array.isArray(value) && isObj(n["items"])) value.forEach((v) => this.harvest(`${ptr}/items`, v, depth + 1));
  }

  /**
   * `value` cut down to the members the schema at `ptr` declares. A constraint schema such as
   * FromInvestorApp declares only `fdEnvelope`, yet validates a whole body; without this, the
   * rest of that body (another action's `message`) would be merged into every template using it.
   * Only plain object schemas (properties, no composition) are cut, recursively through them.
   */
  project(ptr: string, value: unknown, depth = 0): unknown {
    if (depth > MAX_DEPTH || !isObj(value)) return value;
    const n = this.node(ptr);
    const composed = ["$ref", "allOf", "oneOf", "anyOf", "if", "patternProperties"].some((k) => k in n) || n["additionalProperties"] !== undefined;
    if (composed || !isObj(n["properties"])) return value;
    const props = n["properties"] as Obj;
    const out: Obj = {};
    for (const [k, v] of Object.entries(value)) {
      if (k in props) out[k] = this.project(`${ptr}/properties/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, v, depth + 1);
    }
    return out;
  }

  build(ptr: string, name: string | undefined, depth = 0): unknown {
    if (depth > MAX_DEPTH) throw new GenerateError(`schema too deep to assemble at ${ptr}`);
    const n = this.node(ptr);
    const ref = typeof n["$ref"] === "string" ? (n["$ref"] as string) : undefined;
    let out: unknown;
    if (ref?.startsWith(DEF)) {
      const def = ref.slice(DEF.length);
      out = this.harvested.has(def) ? clone(this.harvested.get(def)) : this.build(`/$defs/${def}`, name, depth + 1);
    } else if (n["const"] !== undefined) {
      out = clone(n["const"]);
    } else if (Array.isArray(n["enum"])) {
      const active = n["x-fd-active-values"];
      out = clone(Array.isArray(active) && active.length > 0 ? active[0] : n["enum"][0]);
    } else {
      out = this.byType(ptr, n, name, depth);
    }
    if (Array.isArray(n["allOf"])) {
      (n["allOf"] as unknown[]).forEach((_, i) => {
        out = mergeInto(out, this.build(`${ptr}/allOf/${i}`, name, depth + 1));
      });
    }
    for (const key of ["oneOf", "anyOf"] as const) {
      const list = n[key];
      if (!Array.isArray(list)) continue;
      let chosen: unknown;
      for (let i = 0; i < list.length && chosen === undefined; i++) {
        const candidate = mergeInto(clone(out), this.build(`${ptr}/${key}/${i}`, name, depth + 1));
        if (this.valid(`${ptr}/${key}/${i}`, candidate)) chosen = candidate;
      }
      if (chosen === undefined) throw new GenerateError(`no branch of ${ptr}/${key} could be assembled`);
      out = chosen;
    }
    if (isObj(n["if"]) && (isObj(n["then"]) || isObj(n["else"]))) {
      const branch = this.valid(`${ptr}/if`, out ?? {}) ? "then" : "else";
      if (isObj(n[branch])) out = mergeInto(out, this.build(`${ptr}/${branch}`, name, depth + 1));
    }
    // A schema with no type of its own and nothing composed into it accepts anything; {} will do.
    return out === undefined ? {} : out;
  }

  private byType(ptr: string, n: Obj, name: string | undefined, depth: number): unknown {
    const type = typeof n["type"] === "string" ? (n["type"] as string) : isObj(n["properties"]) || Array.isArray(n["required"]) ? "object" : undefined;
    switch (type) {
      case "object": {
        const out: Obj = {};
        const props = isObj(n["properties"]) ? (n["properties"] as Obj) : {};
        const required = Array.isArray(n["required"]) ? (n["required"] as string[]) : [];
        const fill = (k: string) => {
          if (k in out || !(k in props)) return;
          out[k] = this.build(`${ptr}/properties/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, k, depth + 1);
        };
        required.forEach(fill);
        const dependent = n["dependentRequired"];
        if (isObj(dependent)) for (const [k, deps] of Object.entries(dependent)) if (k in out && Array.isArray(deps)) deps.forEach((d) => fill(String(d)));
        return out;
      }
      case "array": {
        const min = typeof n["minItems"] === "number" ? (n["minItems"] as number) : 0;
        return Array.from({ length: min }, () => (isObj(n["items"]) ? this.build(`${ptr}/items`, name, depth + 1) : {}));
      }
      case "string": {
        if (typeof n["pattern"] === "string") {
          const sample = PATTERN_SAMPLES[n["pattern"] as string];
          if (sample === undefined) throw new GenerateError(`no sample for pattern ${String(n["pattern"])} at ${ptr}`);
          return sample;
        }
        if (typeof n["format"] === "string" && FORMAT_SAMPLES[n["format"] as string]) return FORMAT_SAMPLES[n["format"] as string];
        if (n["contentEncoding"] === "base64") return "AA==";
        if (name && /(Id|Ref|Reference)$/.test(name)) return `${name}-example`;
        return name ? `${name} (example)` : "example";
      }
      case "integer":
      case "number": {
        const min = typeof n["minimum"] === "number" ? (n["minimum"] as number) : typeof n["exclusiveMinimum"] === "number" ? (n["exclusiveMinimum"] as number) + 1 : 1;
        return min;
      }
      case "boolean":
        return true;
      default:
        // No type of its own: whatever `allOf` / `oneOf` / `if` compose decides the value.
        return undefined;
    }
  }
}

interface ExampleRef {
  name: string;
  value: unknown;
}

function examplesOf(doc: JsonObject, media: unknown): ExampleRef[] {
  const m = isObj(media) ? media : undefined;
  const ex = m && isObj(m["examples"]) ? (m["examples"] as Obj) : {};
  return Object.entries(ex).map(([key, e]) => {
    const r = isObj(e) && typeof e["$ref"] === "string" ? (e["$ref"] as string) : undefined;
    const value = r ? getAt(doc, `${r.slice(1)}/value`) : isObj(e) ? e["value"] : undefined;
    return { name: r ? r.replace("#/components/examples/", "") : `inline:${key}`, value: clone(value) };
  });
}

function mediaOf(doc: JsonObject, holder: unknown): unknown {
  const h = isObj(holder) && typeof holder["$ref"] === "string" ? getAt(doc, (holder["$ref"] as string).slice(1)) : holder;
  return isObj(h) ? getAt(h as JsonObject, "/content/application~1json") : undefined;
}

function opOf(doc: JsonObject, action: string): Obj {
  const found: Obj[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!isObj(node)) return;
    if (node["x-fd-action"] === action) found.push(node);
    Object.values(node).forEach(visit);
  };
  visit(doc["paths"]);
  visit(doc["webhooks"]);
  if (found.length !== 1) throw new GenerateError(`expected one operation for ${action}, found ${found.length}`);
  return found[0]!;
}

const isAck = (v: unknown) => isObj(v) && isObj(v["message"]) && isObj((v["message"] as Obj)["ack"]);

const ROLE_OF: Record<string, string> = { INVESTOR_APP: "INVESTOR_APP", DEPOSIT_ISSUER: "DEPOSIT_ISSUER", INDEX: "NETWORK_ADMIN" };

export function buildTemplates(spec: LoadedSpec, routes: RouteTable, bundle: SchemaBundle): Templates {
  const doc = spec.doc;
  const validator = new FdValidator(bundle);
  const asm = new Assembler(bundle, validator);

  // Harvest every worked example along the schema it is attached to.
  const perAction = new Map<string, { request: ExampleRef[]; response: ExampleRef[] }>();
  for (const r of routes.routes) {
    const op = opOf(doc, r.action);
    const request = r.requestSchema ? examplesOf(doc, mediaOf(doc, op["requestBody"])) : [];
    const response = r.responseSchema ? examplesOf(doc, mediaOf(doc, (op["responses"] as Obj)["200"])).filter((e) => !isAck(e.value)) : [];
    perAction.set(r.action, { request, response });
    for (const e of request) asm.harvest(`/actions/${r.action}/request`, e.value);
    for (const e of response) asm.harvest(`/actions/${r.action}/response`, e.value);
  }

  const out: Templates["templates"] = {};
  for (const r of routes.routes) {
    const ex = perAction.get(r.action)!;
    const entry: { request?: Template; response?: Template } = {};

    if (r.requestSchema) {
      const ptr = `/actions/${r.action}/request`;
      const own = ex.request.find((e) => isObj(e.value) && isObj((e.value as Obj)["context"]) && ((e.value as Obj)["context"] as Obj)["action"] === r.action);
      let template: Template | undefined;
      if (own && asm.valid(ptr, own.value)) template = { body: own.value, source: `example:${own.name}` };
      if (!template) {
        for (const e of ex.request) {
          const body = clone(e.value);
          if (!isObj(body) || !isObj(body["context"]) || !isObj(body["fdEnvelope"])) continue;
          const from = String((body["context"] as Obj)["action"]);
          retarget(body, r);
          if (asm.valid(ptr, body)) {
            template = { body, source: `example:${e.name} as ${r.action} (from ${from})` };
            break;
          }
        }
      }
      if (!template) {
        const body = asm.build(ptr, undefined);
        if (isObj(body)) retarget(body, r);
        template = { body, source: "assembled" };
      }
      const check = validator.validateAt(ptr, template.body);
      if (!check.valid) throw new GenerateError(`${r.action} request template is invalid (${template.source}): ${JSON.stringify(check.errors.slice(0, 4))}`);
      entry.request = template;
    }

    if (r.responseSchema) {
      const ptr = `/actions/${r.action}/response`;
      const own = ex.response[0];
      let template: Template | undefined = own && asm.valid(ptr, own.value) ? { body: own.value, source: `example:${own.name}` } : undefined;
      if (!template) {
        // The business branch of the 200: oneOf [business, Ack].
        const branch = `${ptr}/oneOf/0`;
        const body = asm.build(branch, undefined);
        if (isObj(body)) retargetResponse(body, r);
        template = { body, source: "assembled" };
      }
      const check = validator.validateAt(ptr, template.body);
      if (!check.valid) throw new GenerateError(`${r.action} response template is invalid (${template.source}): ${JSON.stringify(check.errors.slice(0, 4))}`);
      entry.response = template;
    }
    out[r.action] = entry;
  }
  return { format: TEMPLATES_FORMAT, spec: routes.spec, templates: out };
}

/** Sets the context action and the envelope's mode, sender role and reply linkage for a request-side body. */
function retarget(body: Obj, r: RouteTable["routes"][number]): void {
  const ctx = isObj(body["context"]) ? (body["context"] as Obj) : (body["context"] = {});
  ctx["action"] = r.action;
  const env = isObj(body["fdEnvelope"]) ? (body["fdEnvelope"] as Obj) : (body["fdEnvelope"] = {});
  env["mode"] = r.mode;
  env["originatorRole"] = ROLE_OF[r.sender];
  if (r.kind === "callback") env["inReplyTo"] = typeof env["inReplyTo"] === "string" ? env["inReplyTo"] : FORMAT_SAMPLES["uuid"];
  else delete env["inReplyTo"];
  if (r.kind === "operation" || r.kind === "webhook") {
    if (r.sender === "DEPOSIT_ISSUER" && !isObj(env["correlation"])) env["correlation"] = {};
  }
}

/** A SYNC answer: same action, sent by the receiver, replying to the request. */
function retargetResponse(body: Obj, r: RouteTable["routes"][number]): void {
  const ctx = isObj(body["context"]) ? (body["context"] as Obj) : (body["context"] = {});
  ctx["action"] = r.action;
  const env = isObj(body["fdEnvelope"]) ? (body["fdEnvelope"] as Obj) : (body["fdEnvelope"] = {});
  env["mode"] = "SYNC";
  env["originatorRole"] = ROLE_OF[r.receiver];
}
