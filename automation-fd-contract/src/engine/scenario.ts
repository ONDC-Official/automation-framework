/**
 * Scenario directives for negative steps (M2-DESIGN D-4: they travel in a flow step's
 * `mock.defaultPayload.fdScenario`), and the `mutate` overrides applied to a finished draft.
 */
import { isRecord } from "../json.js";

export interface FdScenario {
  /**
   * Issuer and index roles: draft a refusal carrying this registered code, whatever the
   * request's merits. Investor-app role: the participant must refuse this request with this code;
   * observe reports a finding when it does not.
   */
  expectError?: string;
  /** Overrides applied after drafting, in order: `"$.message.x=<JSON value>"`. See `applyMutations`. */
  mutate?: (string | { path: string; value: unknown })[];
  /**
   * Investor-app role: send a version-guarded request with a stale `applicationVersion` — this
   * number, or (with `true`) one below the highest seen (one above, when that is 1). The
   * participant must refuse it with `FD-PROTOCOL-0011`.
   */
  staleVersion?: boolean | number;
  /**
   * Investor-app role: echo a `quoteDigest` that is not the current quote's — the replaced
   * quote's after a re-quote, otherwise a digest of other terms. The participant must refuse it
   * with `FD-PRODUCT-0011`.
   */
  wrongDigest?: boolean;
  /**
   * Re-send an earlier message unchanged: same `message_id`, same body. `true` takes the last
   * message the workbench sent for this action; a string names its `message_id`. As investor
   * app, a retry after a timeout; as issuer, a redelivered callback or webhook.
   */
  retry?: boolean | string;
  /**
   * Draft a message the state does not yet allow (for example `on_deposit_booked` before the
   * payment is realised). Without it, such a draft throws.
   */
  outOfOrder?: boolean;
  /**
   * Issuer role: the callback or webhook carries an older snapshot of the application — this
   * version, or (with `true`) the highest one below the current — as if it were delivered late
   * (scenario 38). The investor app must keep the higher version it already holds.
   */
  staleSnapshot?: boolean | number;
  /**
   * Carried through for the playground: deliver the message this many times concurrently, the
   * same `message_id` and the same bytes (scenario 12). The engine ignores it; `observe` judges
   * each acknowledgement.
   */
  deliveries?: number;
  /** Carried through for the playground: do not send (M2-DESIGN §7). The engine ignores it. */
  withhold?: boolean;
  [key: string]: unknown;
}

export class ScenarioError extends Error {
  override name = "ScenarioError";
}

type Token = string | number;

/** Parses the JSONPath subset `$.a.b[0]['c d']["e"]` into tokens. */
export function parseJsonPath(path: string): Token[] {
  let i = 0;
  const tokens: Token[] = [];
  const text = path.trim();
  if (text.startsWith("$")) i = 1;
  while (i < text.length) {
    const c = text[i];
    if (c === ".") {
      const m = /^\.([A-Za-z_$][\w$-]*)/.exec(text.slice(i));
      if (!m?.[1]) throw new ScenarioError(`bad JSONPath ${path} at ${i}`);
      tokens.push(m[1]);
      i += m[0].length;
    } else if (c === "[") {
      const m = /^\[(?:(\d+)|'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\]/.exec(text.slice(i));
      if (!m) throw new ScenarioError(`bad JSONPath ${path} at ${i}`);
      if (m[1] !== undefined) tokens.push(Number(m[1]));
      else tokens.push((m[2] ?? m[3] ?? "").replace(/\\(.)/g, "$1"));
      i += m[0].length;
    } else if (tokens.length === 0 && i === 0) {
      const m = /^([A-Za-z_$][\w$-]*)/.exec(text);
      if (!m?.[1]) throw new ScenarioError(`bad JSONPath ${path}`);
      tokens.push(m[1]);
      i += m[0].length;
    } else {
      throw new ScenarioError(`bad JSONPath ${path} at ${i}`);
    }
  }
  if (tokens.length === 0) throw new ScenarioError(`JSONPath ${path} names the whole document`);
  return tokens;
}

/** Splits `path=value` at the first `=` outside brackets and quotes. */
function splitAssignment(entry: string): [string, string] {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < entry.length; i++) {
    const c = entry[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === "=" && depth === 0) return [entry.slice(0, i), entry.slice(i + 1)];
  }
  throw new ScenarioError(`mutate entry ${JSON.stringify(entry)} is not path=value`);
}

/** A value written after `=`: JSON when it parses (`3`, `"x"`, `{…}`, `null`), else the raw text; `undefined` deletes. */
function parseValue(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === "undefined") return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return text;
  }
}

function setAt(doc: unknown, tokens: Token[], value: unknown, path: string): void {
  let node = doc;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i] as Token;
    const next = tokens[i + 1] as Token;
    const container = node as Record<string | number, unknown>;
    if (!isRecord(node) && !Array.isArray(node)) throw new ScenarioError(`${path}: ${String(token)} has no parent object`);
    if (container[token] === undefined || container[token] === null || typeof container[token] !== "object") {
      container[token] = typeof next === "number" ? [] : {};
    }
    node = container[token];
  }
  const last = tokens[tokens.length - 1] as Token;
  if (!isRecord(node) && !Array.isArray(node)) throw new ScenarioError(`${path}: the parent is not an object or array`);
  const container = node as Record<string | number, unknown>;
  if (value === undefined) {
    if (Array.isArray(node) && typeof last === "number") node.splice(last, 1);
    else delete container[last];
  } else {
    container[last] = value;
  }
}

/**
 * Applies `mutate` overrides to a body, in order, and returns the new body (the input is not
 * changed). Each entry is `"<JSONPath>=<value>"` — `$.message.application.version=3`,
 * `$.message.quote.interestRate.value="9.00"`, `$.fdEnvelope.inReplyTo=undefined` (deletes) — or
 * `{ path, value }`. Missing intermediate objects are created.
 */
export function applyMutations<T>(body: T, mutate: FdScenario["mutate"]): T {
  if (!mutate || mutate.length === 0) return body;
  const out = structuredClone(body);
  for (const entry of mutate) {
    const [path, value] = typeof entry === "string" ? (([p, v]) => [p, parseValue(v)] as const)(splitAssignment(entry)) : [entry.path, entry.value];
    setAt(out, parseJsonPath(path), structuredClone(value), path);
  }
  return out;
}
