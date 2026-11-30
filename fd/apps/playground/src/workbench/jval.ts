/**
 * Runs JVAL tests (the L1 rules in a build's x-validations, as every domain's build writes them) on
 * a payload. FD's rules (fd/spec/validations, generated from the protocol) use this vocabulary, the
 * part of JVAL the Beckn domains' rules use:
 *
 *   a test       { _NAME_, _RETURN_: <expression> | [tests], _CONTINUE_?: <expression>, <variables> }
 *                a group passes when every test in it passes; `_CONTINUE_` true skips the test
 *   variables    a string starting `$.` is a JSONPath into the payload (`.key`, `[n]`, `[*]`); anything
 *                else is a literal (a list of values, a list of patterns); a group's variables are
 *                seen by the tests in it
 *   expressions  `X are present`, `X are unique`, `X all in Y`, `X any in Y`, `X none in Y`,
 *                `X follow regex Y`, `X equal to Y`, with `!`, `&&`, `||` and parentheses
 */
type Json = unknown;
type Vars = Record<string, unknown>;

export interface JvalTest {
  _NAME_: string;
  _RETURN_: string | JvalTest[];
  _CONTINUE_?: string;
  [variable: string]: unknown;
}

export interface JvalFailure {
  /** The failing test's name, with its groups (`QUOTE_REQUEST_REQUIRED > REQUIRED_MESSAGE_SCHEME_ID`). */
  name: string;
  /** Where in the payload, as a JSON pointer (the first offending value), or "/" when none applies. */
  pointer: string;
  /** What the rule says. */
  rule: string;
}

interface Hit {
  value: Json;
  pointer: string;
  present: boolean;
}

/** The values a JSONPath selects, each with its pointer; a missing leaf is a hit that is not present. */
export function select(payload: Json, path: string): Hit[] {
  if (!path.startsWith("$")) return [];
  const steps = [...path.slice(1).matchAll(/\.([^.[\]]+)|\[(\d+|\*)\]/g)].map((m) => (m[1] !== undefined ? m[1] : m[2] === "*" ? "*" : Number(m[2])));
  let hits: Hit[] = [{ value: payload, pointer: "", present: true }];
  for (const step of steps) {
    const next: Hit[] = [];
    for (const h of hits) {
      if (!h.present) continue;
      if (step === "*") {
        if (Array.isArray(h.value)) h.value.forEach((v, i) => next.push({ value: v, pointer: `${h.pointer}/${i}`, present: true }));
        continue;
      }
      const container = h.value as Record<string | number, Json> | null;
      const present = container !== null && typeof container === "object" && Object.prototype.hasOwnProperty.call(container, step) && container[step] !== null && container[step] !== undefined;
      next.push({ value: present ? container![step] : undefined, pointer: `${h.pointer}/${String(step)}`, present });
    }
    hits = next;
  }
  return hits;
}

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

/** Runs `tests` on `payload`; the failures, leaf by leaf. */
export function runTests(tests: JvalTest[], payload: Json, scope: Vars = {}, prefix = ""): JvalFailure[] {
  const out: JvalFailure[] = [];
  for (const t of tests) {
    const vars: Vars = { ...scope };
    for (const [k, v] of Object.entries(t)) if (!k.startsWith("_")) vars[k] = v;
    const name = prefix ? `${prefix} > ${t._NAME_}` : t._NAME_;
    if (t._CONTINUE_ && evaluate(t._CONTINUE_, vars, payload).ok) continue;
    if (Array.isArray(t._RETURN_)) {
      out.push(...runTests(t._RETURN_, payload, vars, name));
      continue;
    }
    const r = evaluate(t._RETURN_, vars, payload);
    if (!r.ok) out.push({ name, pointer: r.pointer ?? "/", rule: t._RETURN_ });
  }
  return out;
}

interface Result {
  ok: boolean;
  /** The first offending value, when the expression is false. */
  pointer?: string;
}

/** Evaluates a JVAL expression. */
export function evaluate(expr: string, vars: Vars, payload: Json): Result {
  const tokens = expr.match(/\(|\)|!|&&|\|\||[^\s()!&|]+/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const take = () => tokens[i++];
  const values = (name: string): Hit[] => {
    const v = vars[name];
    if (typeof v === "string" && v.startsWith("$")) return select(payload, v);
    return listOf(v).map((x) => ({ value: x, pointer: "/", present: true }));
  };
  const atom = (): Result => {
    const x = take()!;
    const word = take();
    if (word === "are") {
      const what = take();
      const hits = values(x);
      if (what === "present") {
        const missing = hits.find((h) => !h.present);
        return hits.length > 0 && !missing ? { ok: true } : { ok: false, pointer: missing?.pointer ?? pointerOf(vars[x]) };
      }
      if (what === "unique") {
        const seen = new Set<string>();
        for (const h of hits.filter((h) => h.present)) {
          const key = JSON.stringify(h.value);
          if (seen.has(key)) return { ok: false, pointer: h.pointer };
          seen.add(key);
        }
        return { ok: true };
      }
      throw new Error(`unknown JVAL operation "are ${String(what)}" in ${expr}`);
    }
    if (word === "all" || word === "any" || word === "none") {
      if (take() !== "in") throw new Error(`expected "in" in ${expr}`);
      const set = values(take()!).map((h) => JSON.stringify(h.value));
      const hits = values(x).filter((h) => h.present).flatMap((h) => (Array.isArray(h.value) ? h.value.map((v, n) => ({ value: v, pointer: `${h.pointer}/${n}`, present: true })) : [h]));
      const inSet = (h: Hit) => set.includes(JSON.stringify(h.value));
      if (word === "all") {
        const bad = hits.find((h) => !inSet(h));
        return bad ? { ok: false, pointer: bad.pointer } : { ok: true };
      }
      if (word === "any") return hits.some(inSet) ? { ok: true } : { ok: false, pointer: hits[0]?.pointer ?? pointerOf(vars[x]) };
      const bad = hits.find(inSet);
      return bad ? { ok: false, pointer: bad.pointer } : { ok: true };
    }
    if (word === "follow") {
      if (take() !== "regex") throw new Error(`expected "regex" in ${expr}`);
      const patterns = values(take()!).map((h) => new RegExp(String(h.value)));
      const bad = values(x).filter((h) => h.present).find((h) => !patterns.every((p) => p.test(String(h.value))));
      return bad ? { ok: false, pointer: bad.pointer } : { ok: true };
    }
    if (word === "equal") {
      if (take() !== "to") throw new Error(`expected "to" in ${expr}`);
      const a = values(x).map((h) => JSON.stringify(h.value));
      const b = values(take()!).map((h) => JSON.stringify(h.value));
      return a.length === b.length && a.every((v, n) => v === b[n]) ? { ok: true } : { ok: false, pointer: values(x)[0]?.pointer ?? pointerOf(vars[x]) };
    }
    throw new Error(`unknown JVAL operation "${String(word)}" in ${expr}`);
  };
  const unary = (): Result => {
    if (peek() === "!") {
      take();
      const r = unary();
      return { ok: !r.ok };
    }
    if (peek() === "(") {
      take();
      const r = or();
      if (take() !== ")") throw new Error(`unbalanced parentheses in ${expr}`);
      return r;
    }
    return atom();
  };
  const and = (): Result => {
    let r = unary();
    while (peek() === "&&") {
      take();
      const s = unary();
      if (r.ok) r = s;
    }
    return r;
  };
  const or = (): Result => {
    let r = and();
    while (peek() === "||") {
      take();
      const s = and();
      r = r.ok ? r : s;
    }
    return r;
  };
  const result = or();
  if (i !== tokens.length) throw new Error(`unexpected "${String(tokens[i])}" in ${expr}`);
  return result;
}

/** A JSONPath as a pointer, for a value that is not there to point at. */
function pointerOf(path: unknown): string {
  return typeof path === "string" && path.startsWith("$") ? path.slice(1).replace(/\[(\d+|\*)\]/g, "/$1").replace(/\./g, "/") || "/" : "/";
}
