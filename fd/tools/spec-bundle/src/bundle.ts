/**
 * Bundles FD's modular protocol source (spec/src/) into the single spec, spec/ondc-fd-protocol.yaml,
 * which every tool, generator and the FD workbench read.
 *
 *   spec/src/openapi.yaml          info, servers, tags, x-fd-* and security, verbatim
 *   spec/src/<module>/*.yaml       each holds any of `paths`, `webhooks` and `components.*`
 *
 * Fragments are joined as text, not parsed and re-dumped, so comments, folded strings and
 * flow-style mappings reach the bundle exactly as written. Modules come in MODULES order and files
 * within a module in FILE_ORDER; a file or folder not listed is an error rather than silently left
 * out, and so is a key defined in two fragments (YAML would keep the last one without saying so).
 *
 * The rules are those of fd-protocol's spec/bundle.py, from which the source was taken: the bundle
 * of the source as imported is byte for byte the spec pinned before the import (see the test).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

export const MODULES = ["shared", "discovery", "quote", "consent", "booking", "payment", "deposits", "servicing", "documents", "grievance"];
export const FILE_ORDER = ["components.yaml", "envelope.yaml", "context.yaml", "common.yaml", "participant.yaml", "errors.yaml", "paths.yaml", "webhooks.yaml", "schemas.yaml", "examples.yaml"];
const TOP_SECTIONS = ["paths", "webhooks"];
const COMPONENT_SECTIONS = ["securitySchemes", "parameters", "requestBodies", "responses", "schemas", "examples"];

// The banner the bundle has always carried (kept so the bundle stays byte-identical to the pinned spec).
const BANNER = `# ──────────────────────────────────────────────────────────────────────────────────────────
# GENERATED FILE -- DO NOT EDIT.
# Bundled from spec/src/ by spec/bundle.py. Edit the fragment under spec/src/, then run
#     python3 spec/check_generated.py --write
# ──────────────────────────────────────────────────────────────────────────────────────────`;

const KEY = /^(\S[^:#]*):\s*$/; // a bare `key:` at column 0
const SUBKEY = /^ {2}(\S[^:#]*):\s*$/; // a bare `key:` at column 2

export class BundleError extends Error {}

const stripBlankEdges = (lines: string[]): string[] => {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a]!.trim()) a++;
  while (b > a && !lines[b - 1]!.trim()) b--;
  return lines.slice(a, b);
};
// Python's str.splitlines() on the files we read (LF only): no trailing empty element.
const splitLines = (text: string): string[] => {
  const lines = text.split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
};

function fragments(src: string): string[] {
  const dirs = readdirSync(src).filter((n) => statSync(join(src, n)).isDirectory());
  const unknown = dirs.filter((n) => !MODULES.includes(n)).sort();
  if (unknown.length) throw new BundleError(`spec/src/ has module folder(s) not listed in MODULES: ${unknown.join(", ")}`);
  const files: string[] = [];
  for (const module of MODULES) {
    const folder = join(src, module);
    if (!existsSync(folder)) throw new BundleError(`module folder spec/src/${module}/ is missing`);
    const present = new Set(readdirSync(folder).filter((n) => n.endsWith(".yaml")));
    const stray = [...present].filter((n) => !FILE_ORDER.includes(n)).sort();
    if (stray.length) throw new BundleError(`spec/src/${module}/ has file(s) not listed in FILE_ORDER: ${stray.join(", ")}`);
    for (const name of FILE_ORDER) if (present.has(name)) files.push(join(folder, name));
  }
  return files;
}

/** {section: body lines} for one fragment: `paths`, `webhooks`, or a components sub-section. */
function split(path: string, rel: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let top: string | null = null;
  let current: string | null = null;
  splitLines(readFileSync(path, "utf8")).forEach((line, i) => {
    const n = i + 1;
    let m = KEY.exec(line);
    if (m) {
      top = m[1]!;
      if (TOP_SECTIONS.includes(top)) current = top;
      else if (top === "components") current = null;
      else throw new BundleError(`${rel}:${n}: unexpected top-level key \`${top}\` (fragments hold only ${TOP_SECTIONS.join(", ")} and components)`);
      if (current && sections.has(current)) throw new BundleError(`${rel}:${n}: \`${current}\` appears twice`);
      if (current) sections.set(current, []);
      return;
    }
    if (top === null) {
      if (line.trim() && !line.startsWith("#")) throw new BundleError(`${rel}:${n}: content before the first section key`);
      return;
    }
    if (top === "components" && (m = SUBKEY.exec(line))) {
      current = m[1]!;
      if (!COMPONENT_SECTIONS.includes(current)) throw new BundleError(`${rel}:${n}: unknown components section \`${current}\``);
      if (sections.has(current)) throw new BundleError(`${rel}:${n}: \`components.${current}\` appears twice`);
      sections.set(current, []);
      return;
    }
    if (current === null) {
      if (line.trim()) throw new BundleError(`${rel}:${n}: line outside any components section`);
      return;
    }
    sections.get(current)!.push(line);
  });
  for (const [k, v] of sections) sections.set(k, stripBlankEdges(v));
  return sections;
}

type Doc = Record<string, unknown> & { components?: Record<string, Record<string, unknown> | null> };

function definedKeys(path: string): Map<string, string[]> {
  const doc = (parse(readFileSync(path, "utf8")) ?? {}) as Doc;
  const keys = new Map<string, string[]>();
  for (const s of TOP_SECTIONS) keys.set(s, Object.keys((doc[s] as object | null) ?? {}));
  for (const s of COMPONENT_SECTIONS) keys.set(s, Object.keys(doc.components?.[s] ?? {}));
  return keys;
}

/** The bundle of `specDir`/src, as text. */
export function bundle(specDir: string): string {
  const src = join(specDir, "src");
  const rootText = readFileSync(join(src, "openapi.yaml"), "utf8");
  const rootLines = stripBlankEdges(splitLines(rootText));
  const clash = Object.keys((parse(rootText) ?? {}) as object).filter((k) => [...TOP_SECTIONS, "components"].includes(k));
  if (clash.length) throw new BundleError(`spec/src/openapi.yaml must not define ${clash.join(", ")}; put them in a module`);

  const all = [...TOP_SECTIONS, ...COMPONENT_SECTIONS];
  const bodies = new Map<string, string[][]>(all.map((s) => [s, []]));
  const owners = new Map<string, Map<string, string[]>>(all.map((s) => [s, new Map()]));
  for (const path of fragments(src)) {
    const rel = path.slice(specDir.length + 1);
    for (const [section, body] of split(path, rel)) if (body.length) bodies.get(section)!.push(body);
    for (const [section, keys] of definedKeys(path)) {
      const o = owners.get(section)!;
      for (const key of keys) o.set(key, [...(o.get(key) ?? []), rel]);
    }
  }
  const dupes = [...owners].flatMap(([s, ks]) => [...ks].filter(([, where]) => where.length > 1).map(([k, where]) => `  ${s}.${k}: ${where.join(", ")}`));
  if (dupes.length) throw new BundleError(`key(s) defined in more than one fragment:\n${dupes.join("\n")}`);

  const joined = (section: string): string[] => {
    const out: string[] = [];
    for (const body of bodies.get(section)!) {
      if (out.length) out.push("");
      out.push(...body);
    }
    return out;
  };
  let out = [...BANNER.split("\n"), ...rootLines, ""];
  for (const section of TOP_SECTIONS) out = [...out, `${section}:`, ...joined(section), ""];
  out.push("components:");
  for (const section of COMPONENT_SECTIONS) if (bodies.get(section)!.length) out = [...out, `  ${section}:`, ...joined(section), ""];
  const text = stripBlankEdges(out).join("\n") + "\n";

  // Every key each fragment defines reached the bundle.
  const parsed = parse(text) as Doc;
  for (const s of TOP_SECTIONS) if (Object.keys((parsed[s] as object | null) ?? {}).length !== owners.get(s)!.size) throw new BundleError(`bundle lost keys in ${s}`);
  for (const s of COMPONENT_SECTIONS) if (Object.keys(parsed.components?.[s] ?? {}).length !== owners.get(s)!.size) throw new BundleError(`bundle lost keys in components.${s}`);
  return text;
}
