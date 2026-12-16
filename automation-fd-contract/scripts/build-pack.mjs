#!/usr/bin/env node
/**
 * Writes pack/<version>/ from src/flowgen (via dist): capability-map.yaml, skeletons.yaml,
 * blocks/*.yaml and pack.lock. Run `npm run build` first. Removes pack files the code no
 * longer produces, so a deleted block cannot linger.
 *
 *   node scripts/build-pack.mjs
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PACK_VERSION, renderPackFiles, renderPackLock } from "../dist/esm/flowgen/pack.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "pack", PACK_VERSION);
const files = renderPackFiles();

const existing = [];
const walk = (d, rel = "") => {
  let entries = [];
  try {
    entries = readdirSync(d, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(join(d, e.name), r);
    else existing.push(r);
  }
};
walk(dir);
for (const r of existing) if (r !== "pack.lock" && !(r in files)) rmSync(join(dir, r));

for (const [rel, text] of Object.entries(files)) {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}
writeFileSync(join(dir, "pack.lock"), renderPackLock(files));
console.log(`pack ${PACK_VERSION}: ${Object.keys(files).length} files written to ${dir}`);
