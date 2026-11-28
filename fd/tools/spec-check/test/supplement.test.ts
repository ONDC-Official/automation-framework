import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { JsonObject } from "@ondc-fd/fd-spec";
import { loadSpec, parseSpecText } from "@ondc-fd/fd-spec";
import type { ErrorCodeSupplement } from "../src/rules/catalogue.ts";
import { checkCatalogue } from "../src/rules/catalogue.ts";
import { errorsOf, freshDoc, PIN_PATH, rulesOf, SPEC_PATH } from "./helpers.ts";

const SUPPLEMENT_PATH = fileURLToPath(new URL("../../../spec/supplements/error-codes.yaml", import.meta.url));
const SPEC_SHA = loadSpec(SPEC_PATH, PIN_PATH).sha256;
const pristine = parseSpecText(readFileSync(SUPPLEMENT_PATH, "utf8"), SUPPLEMENT_PATH);

const fresh = (): ErrorCodeSupplement => ({ doc: structuredClone(pristine), specSha256: SPEC_SHA, path: "error-codes.yaml" });
const codes = (s: ErrorCodeSupplement) => s.doc["codes"] as JsonObject;

function mutation(name: string, expected: string[], mutate: (s: ErrorCodeSupplement) => void) {
  it(name, () => {
    const s = fresh();
    mutate(s);
    const found = rulesOf(checkCatalogue(freshDoc(), s));
    assert.deepEqual(found, [...expected].sort(), JSON.stringify(errorsOf(checkCatalogue(freshDoc(), s)).slice(0, 3)));
  });
}

describe("the workbench error-code supplement", () => {
  it("passes every rule against the pinned spec", () => {
    assert.deepEqual(errorsOf(checkCatalogue(freshDoc(), fresh())), []);
  });

  it("gives every RejectionReason a code, together with the spec", () => {
    const findings = checkCatalogue(freshDoc(), fresh()).filter((f) => f.rule === "CAT-04");
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.severity, "info", findings[0]!.message);
    assert.match(findings[0]!.message, /^23 of 46 RejectionReasons have no code in the spec and are covered/);
  });

  it("codes exactly the reasons the spec leaves uncatalogued", () => {
    const doc = freshDoc();
    const reasons = (((doc["components"] as JsonObject)["schemas"] as JsonObject)["RejectionReason"] as JsonObject)["enum"] as string[];
    const specCatalogue = ((((doc["components"] as JsonObject)["schemas"] as JsonObject)["Error"] as JsonObject)["x-fd-error-codes"]) as JsonObject;
    const inSpec = new Set(Object.values(specCatalogue).map((e) => (e as JsonObject)["reason"] as string));
    const inSupplement = Object.values(codes(fresh())).map((e) => (e as JsonObject)["reason"] as string);
    assert.deepEqual([...inSupplement].sort(), reasons.filter((r) => !inSpec.has(r)).sort());
  });

  it("without it, the 23 reasons are a warning again", () => {
    const findings = checkCatalogue(freshDoc()).filter((f) => f.rule === "CAT-04");
    assert.equal(findings[0]!.severity, "warning");
  });

  mutation("SUP-01 written for another spec", ["SUP-01"], (s) => {
    s.doc["appliesToSpecSha256"] = "0".repeat(64);
  });
  mutation("SUP-02 class differs from the code's range", ["SUP-02"], (s) => {
    (codes(s)["FD-IDENTITY-9001"] as JsonObject)["class"] = "PRODUCT";
  });
  mutation("SUP-02 FIELD_CONSTRAINT_VIOLATED outside PROTOCOL breaks the Error schema", ["SUP-02"], (s) => {
    const entry = codes(s)["FD-PROTOCOL-9002"] as JsonObject;
    delete codes(s)["FD-PROTOCOL-9002"];
    codes(s)["FD-PAYMENT-9099"] = { ...entry, class: "PAYMENT" };
  });
  mutation("SUP-02 entry without a meaning", ["SUP-02"], (s) => {
    delete (codes(s)["FD-CONSENT-9001"] as JsonObject)["meaning"];
  });
  mutation("SUP-03 code outside the 9xxx range", ["SUP-03"], (s) => {
    codes(s)["FD-CONSENT-0001"] = codes(s)["FD-CONSENT-9001"]!;
    delete codes(s)["FD-CONSENT-9001"];
  });
  mutation("SUP-03 re-codes a reason the spec catalogues", ["SUP-03"], (s) => {
    codes(s)["FD-PRODUCT-9099"] = { class: "PRODUCT", reason: "QUOTE_EXPIRED", retryable: false, meaning: "dup" };
  });
  mutation("SUP-04 codes one reason twice", ["SUP-04"], (s) => {
    codes(s)["FD-IDENTITY-9099"] = { class: "IDENTITY", reason: "KYC_FAILED", retryable: false, meaning: "dup" };
  });
  const transport = (s: ErrorCodeSupplement) => s.doc["transportCodes"] as JsonObject;
  mutation("SUP-05 transport code outside 91xx", ["SUP-05"], (s) => {
    transport(s)["FD-PROTOCOL-9201"] = transport(s)["FD-PROTOCOL-9101"]!;
    delete transport(s)["FD-PROTOCOL-9101"];
  });
  mutation("SUP-05 transport code named like a RejectionReason", ["SUP-05"], (s) => {
    (transport(s)["FD-PROTOCOL-9101"] as JsonObject)["name"] = "QUOTE_EXPIRED";
  });
  mutation("SUP-05 transport code carrying a reason", ["SUP-05"], (s) => {
    (transport(s)["FD-PROTOCOL-9101"] as JsonObject)["reason"] = "KYC_FAILED";
  });
  mutation("SUP-05 two transport codes with one name", ["SUP-05"], (s) => {
    (transport(s)["FD-PROTOCOL-9102"] as JsonObject)["name"] = "BODY_NOT_JSON";
  });
  mutation("SUP-05 transport code in the wrong class range", ["SUP-05"], (s) => {
    (transport(s)["FD-PROTOCOL-9103"] as JsonObject)["class"] = "TECHNICAL";
  });
  mutation("SUP-03 reason code in the transport range", ["SUP-03"], (s) => {
    codes(s)["FD-CONSENT-9101"] = codes(s)["FD-CONSENT-9001"]!;
    delete codes(s)["FD-CONSENT-9001"];
  });
  it("a missing entry makes the gap a warning again", () => {
    const s = fresh();
    delete codes(s)["FD-PAYMENT-9002"];
    const f = checkCatalogue(freshDoc(), s).filter((x) => x.rule === "CAT-04");
    assert.equal(f[0]!.severity, "warning");
    assert.match(f[0]!.message, /PAYMENT_FAILED/);
  });
});
