import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { generateAll, INPUTS, OUTPUTS } from "../src/generate.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** A scratch copy of the generator's inputs, to break one thing in. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "fd-generate-"));
  for (const rel of Object.values(INPUTS)) cpSync(join(ROOT, rel), join(dir, rel), { recursive: true });
  return dir;
}
const repin = (dir: string) => {
  const sha = createHash("sha256").update(readFileSync(join(dir, INPUTS.spec))).digest("hex");
  writeFileSync(join(dir, INPUTS.pin), `${sha}  ondc-fd-protocol.yaml\n`);
  return sha;
};

describe("generateAll", () => {
  it("is deterministic", () => assert.deepEqual(generateAll(ROOT), generateAll(ROOT)));

  it("matches the committed generated files", () => {
    const files = generateAll(ROOT);
    for (const [key, rel] of Object.entries(OUTPUTS)) {
      assert.equal(readFileSync(join(ROOT, rel), "utf8"), files[key as keyof typeof files], `${rel} is stale: run npm run generate`);
    }
  });

  it("refuses a spec that does not match its pin", () => {
    const dir = scratch();
    writeFileSync(join(dir, INPUTS.spec), readFileSync(join(dir, INPUTS.spec), "utf8") + "\n# edited\n");
    assert.throws(() => generateAll(dir), /pin/);
  });

  it("refuses to generate from a spec the checker rejects", () => {
    const dir = scratch();
    const text = readFileSync(join(dir, INPUTS.spec), "utf8").replace("x-fd-action: quote_request\n", "x-fd-action: quote.request\n");
    writeFileSync(join(dir, INPUTS.spec), text);
    repin(dir);
    assert.throws(() => generateAll(dir), /spec check has \d+ error/);
  });

  it("refuses fixtures exported for another spec", () => {
    const dir = scratch();
    const p = join(dir, INPUTS.provenance);
    const prov = JSON.parse(readFileSync(p, "utf8"));
    prov.appliesToSpecSha256 = "0".repeat(64);
    writeFileSync(p, JSON.stringify(prov));
    assert.throws(() => generateAll(dir), /re-export/);
  });

  it("refuses a spec that cites a requirement the PRD does not define", () => {
    const dir = scratch();
    const p = join(dir, INPUTS.prd);
    const prd = JSON.parse(readFileSync(p, "utf8"));
    delete prd.requirements["FD-PRD-09"];
    writeFileSync(p, JSON.stringify(prd));
    assert.throws(() => generateAll(dir), /cites FD-PRD-09, which the PRD does not define/);
  });
});

describe("the traceability matrix", () => {
  const m = JSON.parse(readFileSync(join(ROOT, OUTPUTS.traceability), "utf8"));
  it("lists every action, code, requirement, principle, use case and scenario", () => {
    assert.deepEqual(m.counts, { action: 60, error: 47, requirement: 178, principle: 14, useCase: 81, scenario: 60 });
  });
  it("records which actions cite each requirement", () => {
    const item = m.items.find((i: { id: string }) => i.id === "requirement:FD-PRD-09");
    assert.deepEqual(item.citedBy, ["quote_request"]);
  });
});
