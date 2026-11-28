/**
 * The trace tool on a made-up root: evidence counts only conforming exchanges and refusal codes,
 * actions and errors cannot be claimed by tag, unknown tags fail, and the floor only ratchets up.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const CLI = new URL("../src/cli.ts", import.meta.url).pathname;
const items = [
  { id: "action:quote_request", kind: "action", title: "", phase: "P0" },
  { id: "action:quote_read", kind: "action", title: "", phase: "P0" },
  { id: "error:FD-PRODUCT-0007", kind: "error", title: "", phase: null },
  { id: "scenario:6", kind: "scenario", title: "", phase: null },
];

function root(opts: { exchanges?: object[]; tests?: string; floor?: object }): string {
  const dir = mkdtempSync(join(tmpdir(), "fd-trace-"));
  mkdirSync(join(dir, "traceability"));
  writeFileSync(join(dir, "traceability/matrix.json"), JSON.stringify({ items }));
  mkdirSync(join(dir, ".trace"));
  writeFileSync(join(dir, ".trace/exchanges-1.jsonl"), (opts.exchanges ?? []).map((x) => JSON.stringify(x)).join("\n") + "\n");
  writeFileSync(join(dir, "x.test.ts"), opts.tests ?? "");
  if (opts.floor) writeFileSync(join(dir, "floor.json"), JSON.stringify(opts.floor));
  return dir;
}
const run = (dir: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, "--root", dir, "--evidence", ".trace", ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
};
/** A tag line, built so this file itself carries no tag for the real trace run to read. */
const tag = (id: string) => `// @${"covers"} ${id}`;
const covered = (out: string, kind: string) => Number(new RegExp(`${kind}\\s+(\\d+) /`).exec(out)?.[1]);

describe("npm run trace", () => {
  it("counts an action only from a conforming exchange, and a code only where it was a refusal", () => {
    const dir = root({
      exchanges: [
        { action: "quote_request", direction: "out", conforming: true, codes: ["FD-PRODUCT-0007"] },
        { action: "quote_read", direction: "out", conforming: false, codes: [] },
      ],
    });
    const r = run(dir);
    assert.equal(r.code, 0, r.out);
    assert.equal(covered(r.out, "action"), 1);
    assert.equal(covered(r.out, "error"), 1);
  });

  it("refuses an action or error claimed by tag, and an unknown tag", () => {
    assert.equal(run(root({ tests: tag("action:quote_read") })).code, 1);
    assert.equal(run(root({ tests: tag("error:FD-PRODUCT-0007") })).code, 1);
    assert.equal(run(root({ tests: tag("scenario:99") })).code, 1);
    const ok = run(root({ tests: tag("scenario:6") }));
    assert.equal(ok.code, 0, ok.out);
    assert.equal(covered(ok.out, "scenario"), 1);
  });

  it("fails below the floor, passes at or above it, and --update-floor raises it", () => {
    const exchanges = [{ action: "quote_request", direction: "out", conforming: true, codes: [] }];
    const below = run(root({ exchanges, floor: { action: 2 } }), "--floor", "floor.json");
    assert.equal(below.code, 1);
    assert.match(below.out, /action: 1 covered, below the floor of 2/);
    const dir = root({ exchanges, floor: { action: 0 } });
    const above = run(dir, "--floor", "floor.json");
    assert.equal(above.code, 0);
    assert.match(above.out, /raise it/);
    assert.equal(run(dir, "--floor", "floor.json", "--update-floor").code, 0);
    assert.equal((JSON.parse(readFileSync(join(dir, "floor.json"), "utf8")) as { action: number }).action, 1);
  });

  it("fails when there is no evidence to read", () => {
    const dir = mkdtempSync(join(tmpdir(), "fd-trace-"));
    mkdirSync(join(dir, "traceability"));
    writeFileSync(join(dir, "traceability/matrix.json"), JSON.stringify({ items }));
    assert.equal(run(dir).code, 1);
  });
});
