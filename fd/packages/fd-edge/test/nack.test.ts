import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ErrorCodes } from "@ondc-fd/fd-errors";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { FdValidator } from "@ondc-fd/fd-schemas";
import { Evidence, FdEdge, firstSchemaError, MemoryRegistry } from "../src/index.ts";

const routes = loadRouteTable();
const validator = new FdValidator();
const codes = new ErrorCodes();
const edge = new FdEdge({ routes, validator, codes, registry: new MemoryRegistry(), identities: {}, handler: { handle: async () => ({ kind: "received" }) }, evidence: new Evidence() });

describe("NACKs", () => {
  it("are valid ONDC acknowledgements for every transport code", () => {
    for (const c of codes.all().filter((x) => x.reason === null)) {
      const nack = edge.nack({ action: "quote_request" }, c, "test", "INVESTOR_APP", c.name === "SCHEMA_VIOLATION" ? "/message" : undefined);
      const r = validator.def("Ack", nack);
      assert.ok(r.valid, `${c.code}: ${JSON.stringify(r.errors)}`);
    }
  });
  it("carry retryAfter exactly when retryable", () => {
    const n = edge.nack({}, codes.transport("INTERNAL_ERROR"), "x", "INVESTOR_APP") as { error: Record<string, unknown> };
    assert.equal(n.error["retryAfter"], "PT30S");
    const m = edge.nack({}, codes.transport("SIGNATURE_INVALID"), "x", "INVESTOR_APP") as { error: Record<string, unknown> };
    assert.equal(m.error["retryAfter"], undefined);
  });
  it("name the sender as the obliged party", () => {
    const n = edge.nack({}, codes.transport("SIGNATURE_INVALID"), "x", "DEPOSIT_ISSUER") as { error: Record<string, unknown> };
    assert.equal(n.error["obligedParty"], "N-02 DEPOSIT_ISSUER");
  });
});

describe("firstSchemaError", () => {
  it("points at the missing property, not its parent", () => {
    const r = validator.def("Money", { amount: "1.00", currency: "INR" });
    assert.equal(firstSchemaError(r.errors).fieldPath, "/minorUnits");
  });
});
