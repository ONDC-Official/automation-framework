/**
 * The spec bundler: the source in spec/src/ bundles byte for byte into the pinned spec, and each
 * way a fragment can be wrong is refused.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { bundle, BundleError } from "../src/bundle.ts";

const SPEC = resolve(import.meta.dirname, "../../../spec");
const pinned = readFileSync(join(SPEC, "ondc-fd-protocol.yaml.sha256"), "utf8").split(/\s+/)[0];
const copy = () => {
  const dir = mkdtempSync(join(tmpdir(), "fd-spec-"));
  cpSync(join(SPEC, "src"), join(dir, "src"), { recursive: true });
  return dir;
};

describe("spec bundle", () => {
  it("spec/src bundles into the committed spec, whose hash is the pin", () => {
    const text = bundle(SPEC);
    assert.equal(text, readFileSync(join(SPEC, "ondc-fd-protocol.yaml"), "utf8"));
    assert.equal(createHash("sha256").update(text).digest("hex"), pinned);
  });
  it("refuses a file not in the file order", () => {
    const dir = copy();
    writeFileSync(join(dir, "src/quote/extra.yaml"), "paths: {}\n");
    assert.throws(() => bundle(dir), (e) => e instanceof BundleError && /not listed in FILE_ORDER: extra.yaml/.test(e.message));
  });
  it("refuses a module folder not in the module list", () => {
    const dir = copy();
    cpSync(join(dir, "src/quote"), join(dir, "src/loans"), { recursive: true });
    assert.throws(() => bundle(dir), (e) => e instanceof BundleError && /not listed in MODULES: loans/.test(e.message));
  });
  it("refuses a key defined in two fragments", () => {
    const dir = copy();
    const quote = readFileSync(join(dir, "src/quote/schemas.yaml"), "utf8");
    const first = /^ {4}(\w+):/m.exec(quote)![1]!;
    writeFileSync(join(dir, "src/consent/schemas.yaml"), `${readFileSync(join(dir, "src/consent/schemas.yaml"), "utf8").trimEnd()}\n    ${first}:\n      type: string\n`);
    assert.throws(() => bundle(dir), (e) => e instanceof BundleError && new RegExp(`schemas\\.${first}: `).test(e.message));
  });
  it("refuses an unexpected top-level key in a fragment", () => {
    const dir = copy();
    writeFileSync(join(dir, "src/quote/paths.yaml"), `info:\n  title: x\n${readFileSync(join(dir, "src/quote/paths.yaml"), "utf8")}`);
    assert.throws(() => bundle(dir), (e) => e instanceof BundleError && /unexpected top-level key `info`/.test(e.message));
  });
});
