/**
 * Certification (M7): the re-run scope of a spec change.
 *
 * A certificate is evidence against one spec. When the spec changes, `requirementsTouched`
 * says how much of that evidence must be produced again:
 *
 * - `full`, with every requirement ID, for a change to what every message shares: `Context`,
 *   `FdEnvelope` (or a body's `fdEnvelope` or `context` member), the `Ack`/`Nack`/`Error`
 *   schemas and responses and everything they reach, signing (the security schemes, `security`,
 *   `X-Gateway-Authorization`), the error catalogue (`x-fd-error-codes`, wherever it sits), the
 *   release (`info.version`'s numeric part), the envelope and payload versions, and any change
 *   the rules below cannot place (fail closed);
 * - `scoped` for a change to some operations, or to a component only some operations reach
 *   (following `$ref`s transitively): the requirement IDs of those operations, in either spec,
 *   a callback answering for its request's;
 * - `editorial`, with no IDs, when only `description`, `summary`, `example`, `examples` or
 *   `title` text changed, or documentation metadata (`tags`, `externalDocs`, `info` other than
 *   the release and versions).
 */
import { requirementMapFromSpec, type RequirementMap } from "./requirements.js";
import { isRecord, pointer } from "./json.js";
import { actionOf, HTTP_METHODS, parseSpec, releaseOf, specOperations, type SpecDocument } from "./spec.js";

export type SpecChangeScope = "full" | "scoped" | "editorial";

export interface RequirementsTouched {
  scope: SpecChangeScope;
  /** `full`: every requirement ID of either spec. `scoped`: the affected operations'. `editorial`: none. Sorted. */
  requirementIds: string[];
  /** Why, one line per changed subject, the full ones first. */
  reasons: string[];
}

/** Keys whose text is editorial wherever they are a keyword (not a property name or other name). */
export const EDITORIAL_KEYS = ["description", "summary", "example", "examples", "title"] as const;

/** Components every message shares. A change to one, or to anything it reaches, is `full`. */
export const FULL_SCOPE_COMPONENTS = [
  "#/components/schemas/Context",
  "#/components/schemas/FdEnvelope",
  "#/components/schemas/Ack",
  "#/components/schemas/Error",
  "#/components/schemas/GatewayError",
  "#/components/parameters/GatewayAuthorization",
] as const;

const EDITORIAL = new Set<string>(EDITORIAL_KEYS);
/** Objects under these keys are maps whose keys are names (property names, codes, paths…), never keywords. */
const NAME_MAPS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
  "dependentRequired",
  "paths",
  "webhooks",
  "responses",
  "content",
  "headers",
  "encoding",
  "links",
  "variables",
  "mapping",
  "schemas",
  "parameters",
  "requestBodies",
  "securitySchemes",
  "pathItems",
  "x-fd-error-codes",
]);
/** Literal JSON data: kept verbatim. */
const DATA = new Set(["default", "const", "enum"]);
/** Documentation metadata outside any operation or component. */
const DOCUMENTATION_TOP = new Set(["tags", "externalDocs"]);
const INFO_NORMATIVE = new Set(["version", "x-fd-envelope-version", "x-fd-payload-version", "x-fd-phase"]);

type Mode = "normal" | "names" | "callbacks" | "data";

function normalise(node: unknown, mode: Mode): unknown {
  if (Array.isArray(node)) return node.map((v) => normalise(v, mode === "data" ? "data" : "normal"));
  if (!isRecord(node)) return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (mode === "data") {
      out[key] = normalise(value, "data");
    } else if (mode === "names") {
      out[key] = normalise(value, "normal");
    } else if (mode === "callbacks") {
      // `callbacks` maps a name to a callback object, whose keys are runtime expressions, each a path item.
      out[key] = normalise(value, "names");
    } else {
      if (EDITORIAL.has(key)) continue;
      out[key] = normalise(value, DATA.has(key) ? "data" : key === "callbacks" ? "callbacks" : NAME_MAPS.has(key) ? "names" : "normal");
    }
  }
  return out;
}

/** The comparable form of a spec: editorial text and documentation metadata removed. */
function comparable(doc: SpecDocument): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc)) {
    if (DOCUMENTATION_TOP.has(key)) continue;
    if (key === "info" && isRecord(value)) {
      const info: Record<string, unknown> = {};
      // The release is compared on its own (a pre-release label is not on the wire).
      for (const k of INFO_NORMATIVE) if (k !== "version" && k in value) info[k] = normalise(value[k], "normal");
      out.info = info;
      continue;
    }
    out[key] = normaliseTop(key, value);
  }
  return out;
}

function normaliseTop(key: string, value: unknown): unknown {
  if (EDITORIAL.has(key)) return undefined;
  return normalise(value, NAME_MAPS.has(key) ? "names" : "normal");
}

/** Every pointer (as tokens) at which `a` and `b` differ: an added, removed or changed member, or an array of another length. */
function differences(a: unknown, b: unknown, path: string[], out: string[][]): void {
  if (a === b) return;
  if (isRecord(a) && isRecord(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const inA = Object.prototype.hasOwnProperty.call(a, key) && a[key] !== undefined;
      const inB = Object.prototype.hasOwnProperty.call(b, key) && b[key] !== undefined;
      if (inA !== inB) out.push([...path, key]);
      else if (inA) differences(a[key], b[key], [...path, key], out);
    }
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      out.push(path);
      return;
    }
    for (let i = 0; i < a.length; i++) differences(a[i], b[i], [...path, String(i)], out);
    return;
  }
  out.push(path);
}

const COMPONENT_REF = /^#\/components\/([^/]+)\/([^/]+)/;

/** The component a local `$ref` lands in: `#/components/<kind>/<name>`. */
function componentOf(ref: string): string | undefined {
  const m = COMPONENT_REF.exec(ref);
  return m ? `#/components/${m[1]}/${m[2]}` : undefined;
}

/** The components `node` refers to directly (`$ref`, and discriminator `mapping` values), not descending into `skip` keys. */
function refsIn(node: unknown, skip: ReadonlySet<string> = new Set(), out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const v of node) refsIn(v, skip, out);
  } else if (isRecord(node)) {
    for (const [key, value] of Object.entries(node)) {
      if (skip.has(key)) continue;
      if (key === "$ref" && typeof value === "string") {
        const c = componentOf(value);
        if (c) out.add(c);
      } else if (key === "mapping" && isRecord(value)) {
        for (const v of Object.values(value)) {
          const c = typeof v === "string" ? componentOf(v) : undefined;
          if (c) out.add(c);
        }
      } else {
        refsIn(value, skip, out);
      }
    }
  }
  return out;
}

interface Op {
  pointer: string;
  action: string | undefined;
  /** Every component it reaches, transitively. */
  reach: Set<string>;
}

interface Model {
  doc: Record<string, unknown>;
  ops: Op[];
  /** Components reachable from the shared, full-scope roots. */
  shared: Set<string>;
  requirements: RequirementMap;
}

function model(raw: SpecDocument, comparableDoc: Record<string, unknown>): Model {
  const graph = new Map<string, Set<string>>();
  const components = isRecord(comparableDoc.components) ? comparableDoc.components : {};
  for (const [kind, entries] of Object.entries(components)) {
    if (!isRecord(entries)) continue;
    for (const [name, value] of Object.entries(entries)) graph.set(`#${pointer("components", kind, name)}`, refsIn(value));
  }
  const closure = (starts: Iterable<string>): Set<string> => {
    const seen = new Set<string>();
    const stack = [...starts];
    while (stack.length > 0) {
      const node = stack.pop() as string;
      if (seen.has(node)) continue;
      seen.add(node);
      for (const next of graph.get(node) ?? []) stack.push(next);
    }
    return seen;
  };

  const roots = new Set<string>(FULL_SCOPE_COMPONENTS);
  // Every acknowledgement response (Ack202, Nack, AckOnly, GatewayNack): what every call answers with.
  const responses = isRecord(components.responses) ? components.responses : {};
  for (const name of Object.keys(responses)) if (/ack/i.test(name)) roots.add(`#/components/responses/${name}`);

  const doc = comparableDoc as SpecDocument;
  const ops: Op[] = specOperations(doc).map((operation) => {
    const direct = refsIn(operation.op, new Set(["callbacks"]));
    // Path-level parameters and servers apply to every operation of the path item.
    if (operation.kind !== "callback") {
      const item = operation.kind === "request" ? (isRecord(doc.paths) ? doc.paths[operation.path] : undefined) : isRecord(doc.webhooks) ? doc.webhooks[operation.path] : undefined;
      if (isRecord(item)) for (const [key, value] of Object.entries(item)) if (!(HTTP_METHODS as readonly string[]).includes(key)) refsIn(value, new Set(), direct);
    }
    return { pointer: operation.pointer, action: actionOf(operation), reach: closure(direct) };
  });
  return { doc: comparableDoc, ops, shared: closure(roots), requirements: requirementMapFromSpec(raw) };
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

/** The operations a change at `ptr` belongs to: the innermost operation holding it, every operation under it, or else those of the nearest enclosing node. */
function operationsAt(ptr: string, ops: readonly Op[]): Op[] {
  const holding = ops.filter((o) => ptr === o.pointer || ptr.startsWith(`${o.pointer}/`));
  const depth = Math.max(-1, ...holding.map((o) => o.pointer.length));
  const found = [...holding.filter((o) => o.pointer.length === depth), ...ops.filter((o) => o.pointer.startsWith(`${ptr}/`))];
  if (found.length > 0) return found;
  for (let p = ptr; p.lastIndexOf("/") > 0; ) {
    p = p.slice(0, p.lastIndexOf("/"));
    if (p === "/paths" || p === "/webhooks") break;
    const under = ops.filter((o) => o.pointer.startsWith(`${p}/`));
    if (under.length > 0) return under;
  }
  return [];
}

const CONTEXT = "#/components/schemas/Context";
const ENVELOPE_REFS = [CONTEXT, "#/components/schemas/FdEnvelope"];
const SIGNING_REFS = ["#/components/parameters/GatewayAuthorization"];

/** True when `node` refers to the shared `Context` (directly or through allOf/oneOf…). */
function refersToContext(node: unknown): boolean {
  return refsIn(node).has(CONTEXT);
}

/**
 * For a change inside an operation: whether it changes the operation's envelope or signing —
 * a body's `fdEnvelope` member, a `context` member referring to `Context`, a `security`
 * requirement, or whether `Context`, `FdEnvelope` or `X-Gateway-Authorization` is referred to
 * at all. A whole operation added or removed is not such a change.
 */
function sharedChange(tokens: readonly string[], docA: unknown, docB: unknown): string | undefined {
  const memberAt = tokens.findIndex((t, i) => tokens[i - 1] === "properties" && (t === "fdEnvelope" || t === "context"));
  if (memberAt >= 0) {
    const member = tokens.slice(0, memberAt + 1);
    if (tokens[memberAt] === "fdEnvelope" || refersToContext(at(docA, member)) || refersToContext(at(docB, member))) return `a body's ${tokens[memberAt]} member changed`;
  }
  if (tokens[0] !== "paths" && tokens[0] !== "webhooks") return undefined;
  if (tokens.some((t, i) => t === "security" && (HTTP_METHODS as readonly string[]).includes(tokens[i - 1] ?? ""))) return "signing (an operation's security) changed";
  const old = at(docA, tokens);
  const neu = at(docB, tokens);
  if (old === undefined || neu === undefined) return undefined;
  const refsOld = refsIn(old);
  const refsNew = refsIn(neu);
  const differs = (ref: string) => refsOld.has(ref) !== refsNew.has(ref);
  if (ENVELOPE_REFS.some(differs)) return "an operation's context or fdEnvelope changed";
  if (SIGNING_REFS.some(differs)) return "signing (an operation's X-Gateway-Authorization) changed";
  return undefined;
}

function at(doc: unknown, tokens: readonly string[]): unknown {
  let node = doc;
  for (const t of tokens) node = Array.isArray(node) ? node[Number(t)] : isRecord(node) ? node[t] : undefined;
  return node;
}

/**
 * What a change from `oldSpec` to `newSpec` touches, and so what a certificate issued against
 * `oldSpec` must re-run. Both specs are YAML/JSON text or parsed objects.
 */
export function requirementsTouched(oldSpec: string | SpecDocument, newSpec: string | SpecDocument): RequirementsTouched {
  const rawA = parseSpec(oldSpec);
  const rawB = parseSpec(newSpec);
  const docA = comparable(rawA);
  const docB = comparable(rawB);
  const a = model(rawA, docA);
  const b = model(rawB, docB);

  const full = new Map<string, string[]>();
  const scoped = new Map<string, { ids: Set<string>; pointers: string[] }>();
  const addFull = (subject: string, ptr: string) => full.set(subject, [...(full.get(subject) ?? []), ptr]);

  let releaseA: string | undefined;
  let releaseB: string | undefined;
  try {
    releaseA = releaseOf(rawA);
    releaseB = releaseOf(rawB);
  } catch (e) {
    addFull(`the release cannot be read (${(e as Error).message})`, "/info/version");
  }
  if (releaseA !== undefined && releaseB !== undefined && releaseA !== releaseB) addFull(`the release, and so context.version, changed: ${releaseA} → ${releaseB}`, "/info/version");

  const diffs: string[][] = [];
  differences(docA, docB, [], diffs);

  const idsOf = (m: Model, op: Op): string[] => (op.action !== undefined && m.requirements.hasAction(op.action) ? m.requirements.requirementsFor(op.action, { inheritFromRequest: true }) : []);

  for (const tokens of diffs) {
    const ptr = pointer(...tokens);
    const [top, second, third] = tokens;
    if (tokens.includes("x-fd-error-codes")) {
      addFull("the error catalogue (x-fd-error-codes) changed", ptr);
      continue;
    }
    const shared = sharedChange(tokens, docA, docB);
    if (shared !== undefined) {
      addFull(shared, ptr);
      continue;
    }
    switch (top) {
      case "paths":
      case "webhooks": {
        const found = [...operationsAt(ptr, a.ops).map((op) => ({ m: a, op })), ...operationsAt(ptr, b.ops).map((op) => ({ m: b, op }))];
        if (found.length === 0 || found.some(({ op }) => op.action === undefined)) {
          addFull(`a change under /${top} that cannot be placed on an FD operation`, ptr);
          break;
        }
        const actions = sortedUnique(found.map(({ op }) => op.action as string));
        const subject = `operation ${actions.join(", ")} changed`;
        const entry = scoped.get(subject) ?? { ids: new Set<string>(), pointers: [] };
        for (const { m, op } of found) for (const id of idsOf(m, op)) entry.ids.add(id);
        entry.pointers.push(ptr);
        scoped.set(subject, entry);
        break;
      }
      case "components": {
        if (second === undefined || third === undefined) {
          addFull("a whole components section changed", ptr);
          break;
        }
        if (second === "securitySchemes") {
          addFull("signing (components.securitySchemes) changed", ptr);
          break;
        }
        const node = `#${pointer("components", second, third)}`;
        if (a.shared.has(node) || b.shared.has(node)) {
          addFull(`${third} changed, which every message carries (Context, FdEnvelope, Ack, Nack, Error, signing, and what they reach)`, ptr);
          break;
        }
        const found = [...a.ops.filter((op) => op.reach.has(node)).map((op) => ({ m: a, op })), ...b.ops.filter((op) => op.reach.has(node)).map((op) => ({ m: b, op }))];
        if (found.some(({ op }) => op.action === undefined)) {
          addFull(`${third} changed, and an operation reaching it has no x-fd-action`, ptr);
          break;
        }
        const actions = sortedUnique(found.map(({ op }) => op.action as string));
        const subject = actions.length > 0 ? `${third} changed, reached by ${actions.join(", ")}` : `${third} changed, reached by no operation`;
        const entry = scoped.get(subject) ?? { ids: new Set<string>(), pointers: [] };
        for (const { m, op } of found) for (const id of idsOf(m, op)) entry.ids.add(id);
        entry.pointers.push(ptr);
        scoped.set(subject, entry);
        break;
      }
      case "security":
        addFull("signing (security) changed", ptr);
        break;
      case "servers":
        addFull("the servers, the base URL of every operation, changed", ptr);
        break;
      case "info":
        addFull(`info.${second ?? ""} changed`, ptr);
        break;
      default:
        addFull(`an unclassified change (${top ?? "the document"})`, ptr);
    }
  }

  const render = (subject: string, pointers: readonly string[]) => {
    const shown = pointers.slice(0, 3).join(", ");
    return `${subject} (${shown}${pointers.length > 3 ? `, and ${pointers.length - 3} more` : ""})`;
  };
  const scopedReasons = [...scoped.entries()].map(([subject, e]) => `scoped: ${render(subject, e.pointers)}`);
  if (full.size > 0) {
    return {
      scope: "full",
      requirementIds: sortedUnique([...a.requirements.requirementIds, ...b.requirements.requirementIds]),
      reasons: [...[...full.entries()].map(([subject, pointers]) => `full: ${render(subject, pointers)}`), ...scopedReasons],
    };
  }
  if (scoped.size > 0) {
    return { scope: "scoped", requirementIds: sortedUnique([...scoped.values()].flatMap((e) => [...e.ids])), reasons: scopedReasons };
  }
  return {
    scope: "editorial",
    requirementIds: [],
    reasons: [diffs.length === 0 && JSON.stringify(rawA) === JSON.stringify(rawB) ? "editorial: the specs are identical" : "editorial: only description, summary, example(s), title or documentation metadata changed"],
  };
}
