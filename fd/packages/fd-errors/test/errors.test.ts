import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ErrorCatalogueError, ErrorCodes, loadErrorCatalogue } from "../src/index.ts";

const catalogue = loadErrorCatalogue();
const codes = new ErrorCodes(catalogue);

describe("the error catalogue", () => {
  it("holds the spec's 24 codes, the workbench's 23 reason codes and 13 transport codes", () => {
    assert.equal(catalogue.codes.filter((c) => c.source === "spec").length, 24);
    assert.equal(catalogue.codes.filter((c) => c.source === "workbench" && c.reason !== null).length, 23);
    assert.equal(catalogue.codes.filter((c) => c.reason === null).length, 13);
  });
  it("finds a transport code by name, and never by reason", () => {
    assert.equal(codes.transport("SIGNATURE_INVALID").code, "FD-PROTOCOL-9103");
    assert.equal(codes.transport("INTERNAL_ERROR").retryable, true);
    assert.throws(() => codes.transport("QUOTE_EXPIRED"), ErrorCatalogueError);
    assert.throws(() => codes.forReason("SIGNATURE_INVALID"), ErrorCatalogueError);
  });
  it("gives every code a unique name", () => {
    const names = catalogue.codes.map((c) => c.name);
    assert.equal(new Set(names).size - 1, names.length - 2, "only DATA_MISMATCH_WITHIN_APPLICATION, coded in two classes, repeats");
  });
  it("is sorted by code, with no duplicates", () => {
    const list = catalogue.codes.map((c) => c.code);
    assert.deepEqual(list, [...list].sort());
    assert.equal(new Set(list).size, list.length);
  });
  it("finds a code by reason", () => {
    assert.equal(codes.forReason("QUOTE_EXPIRED").code, "FD-PRODUCT-0007");
    assert.equal(codes.forReason("KYC_FAILED").code, "FD-IDENTITY-9001");
    assert.equal(codes.forReason("KYC_FAILED").source, "workbench");
  });
  it("needs the class where a reason has codes in two classes", () => {
    assert.throws(() => codes.forReason("DATA_MISMATCH_WITHIN_APPLICATION"), ErrorCatalogueError);
    assert.equal(codes.forReason("DATA_MISMATCH_WITHIN_APPLICATION", "PROTOCOL").code, "FD-PROTOCOL-0012");
    assert.equal(codes.forReason("DATA_MISMATCH_WITHIN_APPLICATION", "IDENTITY").code, "FD-IDENTITY-0011");
  });
  it("refuses an unknown reason", () => assert.throws(() => codes.forReason("NO_SUCH_REASON"), ErrorCatalogueError));
});
