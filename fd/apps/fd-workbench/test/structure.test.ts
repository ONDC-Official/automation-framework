/**
 * The workbench's layout, checked so it cannot drift (README "How the code is organised"):
 *
 *   - each part of src/ imports only the parts it is allowed to (ALLOWED below), so a change to the
 *     report cannot break flows, a change to flows cannot break recording, and there are no cycles;
 *   - another part is reached only through its index.ts (its public surface); tests may reach inside;
 *   - an index.ts only re-exports;
 *   - every repository path the README and the developer guide name exists;
 *   - nothing in the workbench imports fd-lab (apps/fd-lab): the developer tools plug into it, never the reverse.
 *
 * Changing the layout on purpose: change ALLOWED (and the README's table) in the same change.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const APP = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(APP, "src");
const FD = resolve(APP, "../..");

/** Part → the parts it may import (a part is a folder of src/ or a file at its root). */
const ALLOWED: Record<string, string[]> = {
  "index.ts": ["*"],
  "cli.ts": ["*"],
  "server.ts": ["*"],
  "commands": ["server.ts"],
  "constants.ts": [],
  "workbench-parts.ts": ["state"],
  "fd-api-service": ["fd-mock-service", "validations", "utils"],
  "fd-mock-service": ["workbench-parts.ts", "cache", "utils"],
  "fd-report-service": ["fd-api-service", "fd-mock-service", "validations", "utils"],
  "fd-registry": ["state"],
  "validations": ["fd-mock-service", "utils"],
  "certification": ["workbench-parts.ts", "state"],
  "state": ["cache"],
  "cache": [],
  "utils": [],
};
/** Parts with a public surface: reached from other parts only through their index.ts. */
const BARRELS = new Set(["fd-api-service", "fd-mock-service", "fd-report-service", "fd-registry", "validations"]);

const tsFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? tsFiles(p) : p.endsWith(".ts") ? [p] : [];
  });
const partOf = (abs: string) => relative(SRC, abs).split(sep)[0]!;
const IMPORT = /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+"(\.[^"]+)"|import\(\s*"(\.[^"]+)"\s*\)/g;
const imports = (file: string) => [...readFileSync(file, "utf8").matchAll(IMPORT)].map((m) => m[1] ?? m[2]!);

describe("the workbench's layout", () => {
  const files = tsFiles(SRC);

  it("every part of src/ is in the layout", () => {
    const parts = new Set(files.map(partOf));
    assert.deepEqual([...parts].filter((p) => !(p in ALLOWED)).sort(), [], "a new part: add it to ALLOWED (and the README)");
  });

  it("each part imports only what it is allowed to, and another part only through its index.ts", () => {
    const bad: string[] = [];
    for (const f of files) {
      const from = partOf(f);
      for (const spec of imports(f)) {
        const target = resolve(dirname(f), spec);
        if (!target.startsWith(SRC + sep)) continue; // packages, tools, spec
        const to = partOf(target);
        if (to === from) continue;
        const allowed = ALLOWED[from] ?? [];
        if (!allowed.includes("*") && !allowed.includes(to)) bad.push(`${relative(SRC, f)} → ${to} ("${spec}")`);
        if (BARRELS.has(to) && target !== join(SRC, to, "index.ts")) bad.push(`${relative(SRC, f)} reaches inside ${to} ("${spec}"): import from ${to}/index.ts`);
      }
    }
    assert.deepEqual(bad, []);
  });

  it("the allowed imports have no cycle", () => {
    const visit = (p: string, path: string[]): string | undefined => {
      if (path.includes(p)) return [...path, p].join(" → ");
      for (const q of ALLOWED[p] ?? []) if (q !== "*") {
        const c = visit(q, [...path, p]);
        if (c) return c;
      }
      return undefined;
    };
    for (const p of Object.keys(ALLOWED)) assert.equal(visit(p, []), undefined);
  });

  it("imports nothing from fd-lab: the developer tools plug into the workbench, not the reverse", () => {
    const LAB = resolve(APP, "../fd-lab");
    const bad: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      if (/from\s+"@ondc-fd\/lab"|import\(\s*"@ondc-fd\/lab"/.test(text)) bad.push(relative(SRC, f));
      for (const spec of imports(f)) if (resolve(dirname(f), spec).startsWith(LAB + sep)) bad.push(`${relative(SRC, f)} ("${spec}")`);
    }
    const pkg = JSON.parse(readFileSync(join(APP, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
    if (pkg.dependencies?.["@ondc-fd/lab"]) bad.push("package.json depends on @ondc-fd/lab");
    assert.deepEqual(bad, []);
  });

  it("an index.ts only re-exports", () => {
    for (const p of BARRELS) {
      const lines = readFileSync(join(SRC, p, "index.ts"), "utf8").split("\n").filter((l) => l.trim() && !/^\s*(\/\*\*|\*|\*\/|\/\/)/.test(l));
      assert.deepEqual(lines.filter((l) => !/^export (type )?\{[^}]*\} from "\.\/[^"]+";$/.test(l)), [], `${p}/index.ts`);
    }
  });

  it("every repository path the README and the developer guide name exists", () => {
    const docs = [join(APP, "README.md"), join(FD, "docs", "developing.md")].filter(existsSync);
    const missing: string[] = [];
    for (const doc of docs) {
      for (const m of readFileSync(doc, "utf8").matchAll(/`((?:apps|packages|tools|spec|docs)\/[^`*<>\s]+)`/g)) {
        const p = m[1]!.replace(/[:#].*$/, "").replace(/\/$/, "");
        if (!existsSync(join(FD, p))) missing.push(`${relative(FD, doc)}: ${m[1]}`);
      }
    }
    assert.deepEqual(missing, []);
  });
});
