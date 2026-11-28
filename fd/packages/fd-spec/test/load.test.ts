import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { getAt, listActions, loadSpec, parseSpecText, pointer, SpecParseError, SpecPinError, unresolvedRefs } from "../src/index.ts";

const SPEC = fileURLToPath(new URL("../../../spec/ondc-fd-protocol.yaml", import.meta.url));

describe("loadSpec", () => {
  it("loads the pinned spec when the pin matches", () => {
    const spec = loadSpec(SPEC, `${SPEC}.sha256`);
    assert.equal(spec.sha256, "7b5b8efbe9d73a0996254862f16e6b19afc351797d95c111e00d18c59dc49f9c");
    assert.equal(getAt(spec.doc, "/info/version"), "0.1.4-draft");
  });

  it("refuses a spec whose bytes do not match the pin", () => {
    const dir = mkdtempSync(join(tmpdir(), "fd-spec-"));
    const file = join(dir, "spec.yaml");
    writeFileSync(file, "openapi: 3.1.0\n");
    writeFileSync(`${file}.sha256`, `${"0".repeat(64)}  spec.yaml\n`);
    assert.throws(() => loadSpec(file, `${file}.sha256`), SpecPinError);
  });

  it("refuses duplicate keys rather than silently keeping one", () => {
    assert.throws(() => parseSpecText("a: 1\na: 2\n"), SpecParseError);
  });
});

describe("pointer", () => {
  it("escapes / and ~ in tokens", () => {
    assert.equal(pointer("paths", "/a~b/{id}"), "/paths/~1a~0b~1{id}");
  });
});

describe("listActions on the pinned spec", () => {
  const doc = loadSpec(SPEC).doc;
  const actions = listActions(doc);
  it("finds 60 actions: 35 operations, 15 callbacks, 10 webhooks", () => {
    assert.equal(actions.length, 60);
    assert.equal(actions.filter((a) => a.kind === "operation").length, 35);
    assert.equal(actions.filter((a) => a.kind === "callback").length, 15);
    assert.equal(actions.filter((a) => a.kind === "webhook").length, 10);
  });
  it("merges path-level parameters into the operation", () => {
    const confirm = actions.find((a) => a.action === "application_confirm")!;
    assert.ok(confirm.parameters.some((p) => JSON.stringify(p).includes("ApplicationId")));
  });
  it("records each callback's operation", () => {
    const cb = actions.find((a) => a.action === "on_application_confirm")!;
    assert.equal(cb.kind, "callback");
    assert.equal(cb.parentAction, "application_confirm");
  });
  it("resolves every reference", () => assert.deepEqual(unresolvedRefs(doc), []));
});
