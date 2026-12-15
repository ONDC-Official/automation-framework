import Ajv2020Module from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { CatalogueError, isRecord, loadCatalogue, walkJson, type SpecDocument } from "../src/index.js";
import { SPEC, inlineExample } from "./helpers.js";

const catalogue = loadCatalogue(SPEC);

// An independent check: the spec's own Error schema, compiled by a JSON Schema 2020-12 validator.
const Ajv2020 = ((Ajv2020Module as unknown as { default?: unknown }).default ?? Ajv2020Module) as new (opts: object) => {
  addSchema(schema: object): void;
  getSchema(ref: string): ((data: unknown) => boolean) & { errors?: unknown[] | null };
};
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema({ $id: "https://fd.example/spec.json", components: SPEC.components as object });
const validateError = ajv.getSchema("https://fd.example/spec.json#/components/schemas/Error");

const ERROR_EXAMPLE = "/components/responses/Nack/content/application~1json/examples/capabilityNotDeclared";

function needsFieldPath(code: string): boolean {
  return catalogue.fieldPathReasons.includes(catalogue.get(code).reason);
}

describe("loadCatalogue", () => {
  it("reads the 24 registered codes from x-fd-error-codes", () => {
    expect(catalogue.entries.size).toBe(24);
    expect(catalogue.get("FD-PROTOCOL-0011")).toEqual({
      code: "FD-PROTOCOL-0011",
      class: "PROTOCOL",
      reason: "STALE_APPLICATION_STATE",
      retryable: false,
      meaning: expect.stringContaining("applicationVersion"),
    });
    expect(catalogue.get("FD-PRODUCT-0011").reason).toBe("QUOTE_DIGEST_MISMATCH");
    expect(catalogue.get("FD-PARTICIPANT-0003").class).toBe("PARTICIPANT");
  });

  it("agrees entry by entry with the spec", () => {
    const codes = ((SPEC.components as Record<string, Record<string, Record<string, unknown>>>).schemas!.Error!["x-fd-error-codes"]) as Record<string, Record<string, unknown>>;
    for (const [code, entry] of Object.entries(codes)) {
      expect(catalogue.get(code)).toEqual({ code, ...entry });
    }
  });

  it("reads the class and reason enums and the fieldPath reasons from the Error schema", () => {
    expect(catalogue.errorClasses).toEqual(["PROTOCOL", "PARTICIPANT", "ELIGIBILITY", "PRODUCT", "IDENTITY", "CONSENT", "PAYMENT", "SERVICING", "TECHNICAL"]);
    expect(catalogue.reasons).toContain("STALE_APPLICATION_STATE");
    expect(catalogue.reasons).toHaveLength(46);
    expect(catalogue.fieldPathReasons).toHaveLength(18);
    expect(catalogue.fieldPathReasons).toContain("DATA_MISMATCH_WITHIN_APPLICATION");
  });

  it("knows that two codes share DATA_MISMATCH_WITHIN_APPLICATION", () => {
    expect(catalogue.codesForReason("DATA_MISMATCH_WITHIN_APPLICATION")).toEqual(["FD-IDENTITY-0011", "FD-PROTOCOL-0012"]);
  });

  it("finds x-fd-error-codes wherever it sits", () => {
    const moved = structuredClone(SPEC) as Record<string, any>;
    const codes = moved.components.schemas.Error["x-fd-error-codes"];
    delete moved.components.schemas.Error["x-fd-error-codes"];
    moved.info["x-fd-error-codes"] = codes;
    expect(loadCatalogue(moved as SpecDocument).entries.size).toBe(24);
  });

  it("fails closed when the catalogue is missing or inconsistent", () => {
    const none = structuredClone(SPEC) as Record<string, any>;
    delete none.components.schemas.Error["x-fd-error-codes"];
    expect(() => loadCatalogue(none as SpecDocument)).toThrow(/no x-fd-error-codes/);

    const bad = structuredClone(SPEC) as Record<string, any>;
    bad.components.schemas.Error["x-fd-error-codes"]["FD-SERVICING-0005"].class = "PRODUCT";
    expect(() => loadCatalogue(bad as SpecDocument)).toThrow(CatalogueError);
    expect(() => loadCatalogue(bad as SpecDocument)).toThrow(/must be class SERVICING/);
  });
});

describe("makeError", () => {
  it("builds a spec-valid Error for every registered code", () => {
    for (const code of catalogue.entries.keys()) {
      const error = catalogue.makeError(code, {
        obligedParty: "N-01 INVESTOR_APP",
        ...(needsFieldPath(code) ? { fieldPath: "/message/depositTerms/principal" } : {}),
      });
      expect(validateError(error), `${code}: ${JSON.stringify(validateError.errors)}`).toBe(true);
      expect(catalogue.errorProblems(error)).toEqual([]);
      expect(error.class).toBe(catalogue.get(code).class);
      expect(error.message).toBe(catalogue.get(code).meaning);
    }
  });

  it("carries the optional members it is given", () => {
    const error = catalogue.makeError("FD-PROTOCOL-0011", {
      obligedParty: "N-01 INVESTOR_APP",
      message: "applicationVersion 4 is stale; the application is at 5.",
      remedy: "Re-read with application_read.",
      reference: "5",
    });
    expect(error).toEqual({
      code: "FD-PROTOCOL-0011",
      class: "PROTOCOL",
      reason: "STALE_APPLICATION_STATE",
      message: "applicationVersion 4 is stale; the application is at 5.",
      obligedParty: "N-01 INVESTOR_APP",
      retryable: false,
      remedy: "Re-read with application_read.",
      reference: "5",
    });
    expect(validateError(error)).toBe(true);
  });

  it("throws for an unknown code", () => {
    expect(() => catalogue.makeError("FD-PROTOCOL-9999", { obligedParty: "N-01 INVESTOR_APP" })).toThrow(/unknown error code/);
  });

  it("requires fieldPath where the reason names a field", () => {
    expect(() => catalogue.makeError("FD-PROTOCOL-0012", { obligedParty: "N-01 INVESTOR_APP" })).toThrow(/fieldPath is required/);
    expect(() => catalogue.makeError("FD-SERVICING-0007", { obligedParty: "N-01 INVESTOR_APP" })).toThrow(/fieldPath is required/);
  });

  it("requires obligedParty and refuses retryAfter on a non-retryable code", () => {
    expect(() => catalogue.makeError("FD-PRODUCT-0007", { obligedParty: " " })).toThrow(/obligedParty is required/);
    expect(() => catalogue.makeError("FD-PRODUCT-0007", { obligedParty: "N-01 INVESTOR_APP", retryAfter: "PT30S" })).toThrow(/not retryable/);
  });
});

describe("errorProblems", () => {
  it("accepts every FD error in the spec's worked examples", () => {
    let seen = 0;
    for (const [ptr, node] of walkJson((SPEC.components as Record<string, unknown>))) {
      if (!isRecord(node) || typeof node.code !== "string" || !node.code.startsWith("FD-") || !("obligedParty" in node)) continue;
      seen++;
      expect(catalogue.errorProblems(node), ptr).toEqual([]);
      expect(validateError(node), ptr).toBe(true);
    }
    expect(seen).toBeGreaterThanOrEqual(10);
  });

  it("rejects what the spec's must-fail Error payloads reject (validate_examples.py)", () => {
    const base = inlineExample(ERROR_EXAMPLE).error as Record<string, unknown>;
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ["FIELD_CONSTRAINT_VIOLATED without fieldPath", { class: "PROTOCOL", reason: "FIELD_CONSTRAINT_VIOLATED" }, /fieldPath is required/],
      ["a nomination error without fieldPath", { class: "PROTOCOL", reason: "NOMINEE_LIMIT_EXCEEDED" }, /fieldPath is required/],
      ["a nomination error marked retryable", { class: "PROTOCOL", reason: "APPOINTEE_REQUIRED", fieldPath: "/message/nominees/1", retryable: true, retryAfter: "PT30S" }, /retryable must be false/],
      ["a PREVIEW_MISMATCH error without fieldPath", { class: "SERVICING", reason: "PREVIEW_MISMATCH" }, /fieldPath is required/],
      ["a PREVIEW_EXPIRED error in the wrong class", { class: "PRODUCT", reason: "PREVIEW_EXPIRED" }, /class must be SERVICING/],
      ["an amount rejection without fieldPath", { class: "SERVICING", reason: "WITHDRAWAL_BELOW_MINIMUM" }, /fieldPath is required/],
      ["a lock-in rejection in the wrong class", { class: "PRODUCT", reason: "WITHIN_LOCK_IN" }, /class must be SERVICING/],
    ];
    expect(catalogue.errorProblems(base)).toEqual([]);
    for (const [name, change, expected] of cases) {
      const error = { ...base, ...change };
      expect(validateError(error), `${name}: the spec's schema must reject it too`).toBe(false);
      expect(catalogue.errorProblems(error).join("; "), name).toMatch(expected);
    }
  });

  it("flags an unregistered code, and a code whose class or reason disagree with the catalogue", () => {
    const base = inlineExample(ERROR_EXAMPLE).error as Record<string, unknown>;
    expect(catalogue.errorProblems({ ...base, code: "FD-PARTICIPANT-0001" })).toContain("code FD-PARTICIPANT-0001 is not a registered code");
    expect(catalogue.errorProblems({ ...base, class: "PROTOCOL" }).join()).toMatch(/is class PARTICIPANT/);
    expect(catalogue.errorProblems({ ...base, reason: "KYC_FAILED" }).join()).toMatch(/has reason SERVICING_ACTION_NOT_DECLARED/);
    expect(catalogue.errorProblems({ ...base, retryable: true }).join()).toMatch(/retryAfter is required/);
    expect(catalogue.errorProblems({ code: "FD-PRODUCT-0007" }).length).toBeGreaterThanOrEqual(4);
  });
});
