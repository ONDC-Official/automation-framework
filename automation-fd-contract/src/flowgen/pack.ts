/**
 * The pack: flowgen's rules, skeletons and blocks written out as YAML under `pack/<version>/`,
 * for review and for the certificate's `packSha256`. The TypeScript in this folder is the
 * source; `scripts/build-pack.mjs` writes the files and a test fails when they drift.
 */
import { createHash } from "node:crypto";
import { stringify } from "yaml";
import { BLOCKS, isRunnerStep } from "./blocks.js";
import { RULES } from "./rules.js";
import { SKELETONS } from "./skeletons.js";
import type { BlockStep } from "./types.js";

/** The pack's version, the FD release it is written for: the folder under `pack/`. */
export const PACK_VERSION = "0.1.4";

const HEADER = (what: string): string =>
  `# ${what}\n# GENERATED from src/flowgen by scripts/build-pack.mjs: edit the TypeScript, then rebuild.\n\n`;

// A block step as YAML: a runner step becomes `{<runner>: text}`; optional keys appear only when set,
// so the pack shows what each step specifies and nothing else.
const stepOut = (s: BlockStep): Record<string, unknown> => {
  if (isRunnerStep(s)) return s.expect === undefined ? { [s.runner]: s.text } : { [s.runner]: s.text, expect: s.expect };
  const o: Record<string, unknown> = { action: s.action, expect: s.expect };
  if (s.label !== undefined) o.label = s.label;
  if (s.raw) o.raw = true;
  if (s.side !== undefined) o.side = s.side;
  if (s.inputs !== undefined) o.inputs = s.inputs;
  if (s.scenario !== undefined) o.scenario = s.scenario;
  return o;
};

/** Every pack file, path (relative to `pack/<version>/`) → text, without the lock. */
export function renderPackFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  files["capability-map.yaml"] =
    HEADER("capability-map.yaml: the rules that read declared fields and pick flow skeletons") +
    stringify(
      RULES.map((r) => {
        const o: Record<string, unknown> = { id: r.id, level: r.level, reads: r.reads.split(/,\s*/), when: r.when, skeleton: r.skeleton, type: r.type };
        if (r.scenarios) o.scenarios = r.scenarios;
        if (r.needs) o.needs = r.needs;
        return o;
      }),
      { lineWidth: 0 },
    );
  files["skeletons.yaml"] =
    HEADER("skeletons.yaml: each flow as a chain of blocks; skeletons nest; items may be conditional or repeated") +
    stringify(
      Object.fromEntries(
        Object.entries(SKELETONS).map(([id, sk]) => [
          id,
          {
            title: sk.title,
            // Conditions are functions: the pack carries their wording (`cond`) under `if`.
            chain: sk.chain.map((it) => {
              if (typeof it === "string") return it;
              const o: Record<string, unknown> = "skeleton" in it ? { skeleton: it.skeleton } : { block: it.block };
              if ("each" in it && it.each !== undefined) o.each = it.each;
              if (it.cond !== undefined) o.if = it.cond;
              return o;
            }),
          },
        ]),
      ),
      { lineWidth: 0 },
    );
  for (const [id, b] of Object.entries(BLOCKS))
    files[`blocks/${id.toLowerCase()}.yaml`] =
      HEADER(`blocks/${id.toLowerCase()}.yaml: reusable steps; the spec action and what must come back`) +
      stringify({ [id]: { title: b.title, steps: b.steps.map(stepOut) } }, { lineWidth: 0 });
  return files;
}

// Over the UTF-8 bytes, as the files are written, so pack.lock can be checked with sha256sum.
const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** `pack.lock`: sha256 of every file, sorted by path, and `packSha256` over those lines. */
export function renderPackLock(files: Record<string, string>): string {
  const lines = Object.keys(files)
    .sort()
    .map((p) => `${sha256(files[p] ?? "")}  ${p}`);
  return `# pack.lock: sha256 of every pack file. packSha256 is the sha256 of the lines below.\npackVersion: ${PACK_VERSION}\npackSha256: ${sha256(lines.join("\n"))}\nfiles:\n${lines.map((l) => `  - "${l}"`).join("\n")}\n`;
}

/** The pack's own hash, as the certificate records it. */
export function packSha256(): string {
  // Computed from the rendered files, not read from pack.lock: it is what this code generates.
  const files = renderPackFiles();
  const lines = Object.keys(files)
    .sort()
    .map((p) => `${sha256(files[p] ?? "")}  ${p}`);
  return sha256(lines.join("\n"));
}
