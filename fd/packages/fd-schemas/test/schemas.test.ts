/**
 * fd-schemas on its own: the bundle is refused when it is not the one generated from the pinned spec,
 * and the validator judges requests, answers and named definitions as the spec's schemas say.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { loadTemplates } from "@ondc-fd/fd-templates";
import { BUNDLE_PATH, FdValidator, loadSchemaBundle, SchemaBundleError } from "../src/index.ts";

const bundle = loadSchemaBundle();
const v = new FdValidator(bundle);
const templates = loadTemplates().templates;

describe("the schema bundle", () => {
  it("loads, and is the one generated from the pinned spec", () => {
    assert.equal(bundle.spec.sha256, "7b5b8efbe9d73a0996254862f16e6b19afc351797d95c111e00d18c59dc49f9c");
    assert.throws(() => loadSchemaBundle(BUNDLE_PATH, "0".repeat(64)), SchemaBundleError);
  });
  it("refuses a bundle edited after it was generated (its hash no longer matches)", () => {
    const edited = JSON.parse(readFileSync(BUNDLE_PATH, "utf8"));
    edited.$defs.Money = { type: "string" };
    const file = join(mkdtempSync(join(tmpdir(), "fd-schemas-")), "schemas.json");
    writeFileSync(file, JSON.stringify(edited));
    assert.throws(() => loadSchemaBundle(file), /bundleHash/);
  });
});

describe("the validator", () => {
  it("accepts the template body of every action with a request schema", () => {
    for (const [action, t] of Object.entries(templates)) {
      if (!t.request || !bundle.actions[action]?.request) continue;
      const r = v.request(action, t.request.body);
      assert.ok(r.valid, `${action}: ${JSON.stringify(r.errors.slice(0, 2))}`);
    }
  });
  it("refuses a request with a required member missing, naming where", () => {
    const body = structuredClone(templates["quote_request"]!.request!.body) as Record<string, unknown>;
    delete body["message"];
    const r = v.request("quote_request", body);
    assert.equal(r.valid, false);
    assert.ok(r.errors.some((e) => e.keyword === "required"));
  });
  it("judges a SYNC answer and a named definition", () => {
    assert.ok(v.response("quote_request", templates["quote_request"]!.response!.body).valid);
    assert.equal(v.def("Money", { amount: "10.00", currency: "INR", minorUnits: 2 }).valid, true);
    assert.equal(v.def("Money", { amount: 10 }).valid, false);
  });
  it("refuses to validate against a definition the spec does not have", () => {
    assert.throws(() => v.def("NoSuchSchema", {}));
  });
});
