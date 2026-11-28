import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { JsonObject } from "@ondc-fd/fd-spec";
import { checkCatalogue } from "../src/rules/catalogue.ts";
import { checkExamples } from "../src/rules/examples.ts";
import { checkStructure } from "../src/rules/structure.ts";
import type { Finding } from "../src/types.ts";
import { deleteAt, errorsOf, freshDoc, P, rulesOf, setAt } from "./helpers.ts";

type Check = (doc: JsonObject) => Finding[];

/**
 * Each case breaks the pinned spec in exactly one way and asserts that the expected rule — and
 * only that rule — reports an error. This is what makes a clean report on the real spec
 * meaningful: every rule is shown to fire.
 */
function mutation(name: string, check: Check, expected: string[], mutate: (doc: JsonObject) => void) {
  it(name, () => {
    const doc = freshDoc();
    mutate(doc);
    const found = rulesOf(check(doc));
    assert.deepEqual(found, [...expected].sort(), `expected ${expected.join(",")}, got ${found.join(",") || "nothing"}: ${JSON.stringify(errorsOf(check(doc)).slice(0, 3))}`);
  });
}

const QUOTES = P.op("/quotes", "post");
const APPS = P.op("/applications", "post");
const APP_READ = P.op("/applications/{applicationId}", "get");
const CONFIRM = P.op("/applications/{applicationId}/confirm", "post");
const CB_CREATE = `${APPS}/callbacks/on_application_create/{$request.body#~1context~1bap_uri}~1on_application_create/post`;

describe("the pinned spec", () => {
  it("has no structural errors", () => assert.deepEqual(errorsOf(checkStructure(freshDoc())), []));
  it("has no example errors", () => assert.deepEqual(errorsOf(checkExamples(freshDoc())), []));
  it("has no catalogue or enum errors", () => assert.deepEqual(errorsOf(checkCatalogue(freshDoc())), []));
});

describe("structure rules fire", () => {
  mutation("STR-01 wrong openapi version", checkStructure, ["STR-01"], (d) => setAt(d, "/openapi", "3.0.3"));
  mutation("REF-01 dangling reference", checkStructure, ["REF-01"], (d) =>
    setAt(d, "/components/schemas/Quote/properties/quoteId", { $ref: "#/components/schemas/NoSuchSchema" }),
  );
  mutation("ACT-01 operation without an action", checkStructure, ["ACT-01"], (d) => deleteAt(d, `${QUOTES}/x-fd-action`));
  mutation("ACT-02 dotted action name", checkStructure, ["ACT-02"], (d) => setAt(d, `${QUOTES}/x-fd-action`, "quote.request"));
  mutation("ACT-03 duplicate action", checkStructure, ["ACT-03"], (d) => setAt(d, `${QUOTES}/x-fd-action`, "application_create"));
  mutation("ACT-04 duplicate operationId", checkStructure, ["ACT-04"], (d) => setAt(d, `${QUOTES}/operationId`, "createApplication"));
  mutation("ACT-05 missing x-fd-phase", checkStructure, ["ACT-05"], (d) => deleteAt(d, `${QUOTES}/x-fd-phase`));
  mutation("ACT-06 undeclared action group", checkStructure, ["ACT-06"], (d) => setAt(d, `${QUOTES}/x-fd-action-group`, "TRADING"));
  mutation("MOD-01 webhook marked SYNC", checkStructure, ["MOD-01"], (d) => setAt(d, "/webhooks/on_deposit_booked/post/x-fd-mode", "SYNC"));
  mutation("MOD-02 ASYNC operation without callbacks", checkStructure, ["MOD-02"], (d) => deleteAt(d, `${CONFIRM}/callbacks`));
  mutation("MOD-02 ASYNC operation answering 202 with the wrong body", checkStructure, ["MOD-02"], (d) =>
    setAt(d, `${CONFIRM}/responses/202`, { $ref: "#/components/responses/AckOnly" }),
  );
  mutation("MOD-03 callback answering with Nack", checkStructure, ["MOD-03"], (d) =>
    setAt(d, `${CB_CREATE}/responses/200`, { $ref: "#/components/responses/Nack" }),
  );
  mutation("MOD-04 version guard on a SYNC read", checkStructure, ["MOD-04"], (d) => setAt(d, `${APP_READ}/x-fd-version-guard`, "application"));
  mutation("DIR-01 on_* webhook sent by the investor app", checkStructure, ["DIR-01"], (d) =>
    setAt(d, "/webhooks/on_deposit_booked/post/x-fd-caller", "N-01 INVESTOR_APP"),
  );
  mutation("DIR-02 request body marked as sent by the issuer", checkStructure, ["DIR-02"], (d) =>
    setAt(d, `${APPS}/requestBody/content/application~1json/schema/allOf/0/$ref`, "#/components/schemas/FromIssuer"),
  );
  mutation("DIR-03 callback addressed to the wrong path", checkStructure, ["DIR-03"], (d) => {
    const callbacks = (((d["paths"] as JsonObject)["/applications"] as JsonObject)["post"] as JsonObject)["callbacks"] as JsonObject;
    const cb = callbacks["on_application_create"] as JsonObject;
    const item = cb["{$request.body#/context/bap_uri}/on_application_create"]!;
    delete cb["{$request.body#/context/bap_uri}/on_application_create"];
    cb["{$request.body#/context/bap_uri}/application_created"] = item;
  });
  mutation("DIR-03 callback running the same way as its operation", checkStructure, ["DIR-01", "DIR-03"], (d) => {
    setAt(d, `${CB_CREATE}/x-fd-caller`, "N-01 INVESTOR_APP");
    setAt(d, `${CB_CREATE}/x-fd-callee`, "N-02 DEPOSIT_ISSUER");
  });
  mutation("PTH-01 undeclared path parameter", checkStructure, ["PTH-01"], (d) =>
    setAt(d, "/paths/~1applications~1{applicationId}~1confirm/parameters", [{ $ref: "#/components/parameters/GatewayAuthorization" }]),
  );
  mutation("PTH-02 GET with a body (also lacks a direction marker)", checkStructure, ["DIR-02", "PTH-02"], (d) =>
    setAt(d, `${APP_READ}/requestBody`, { content: { "application/json": { schema: { type: "object" } } } }),
  );
});

describe("example rules fire", () => {
  mutation("EX-01 money as a number", checkExamples, ["EX-01"], (d) =>
    setAt(d, `${P.example("QuoteResponse")}/message/quote/projectedMaturityAmount/amount`, 541216.04),
  );
  mutation("EX-01 missing required field", checkExamples, ["EX-01"], (d) => deleteAt(d, `${P.example("QuoteRequest")}/message/depositTerms`));
  mutation("EX-01 schema-level example breaks its schema", checkExamples, ["EX-01"], (d) =>
    setAt(d, "/components/schemas/Timestamp/examples/0", "19-09-2026"),
  );
  mutation("EX-02 wrong context.action", checkExamples, ["EX-02"], (d) => setAt(d, `${P.example("QuoteRequest")}/context/action`, "quote_read"));
  mutation("EX-03 wrong context.version", checkExamples, ["EX-03"], (d) => setAt(d, `${P.example("QuoteRequest")}/context/version`, "0.1.3"));
  mutation("EX-04 wrong mode", checkExamples, ["EX-04"], (d) => setAt(d, `${P.example("QuoteRequest")}/fdEnvelope/mode`, "ASYNC_ACK_CALLBACK"));
  mutation("EX-05 response sent as the wrong role", checkExamples, ["EX-05"], (d) =>
    setAt(d, `${P.example("QuoteResponse")}/fdEnvelope/originatorRole`, "NETWORK_ADMIN"),
  );
  mutation("EX-06 guarded request without applicationVersion", checkExamples, ["EX-06"], (d) =>
    deleteAt(d, `${P.example("SubmitPartiesRequest")}/fdEnvelope/correlation/applicationVersion`),
  );
  mutation("EX-07 correlation version differs from the application's", checkExamples, ["EX-07"], (d) =>
    setAt(d, `${P.example("ApplicationCallbackAccepted")}/fdEnvelope/correlation/applicationVersion`, 2),
  );
  mutation("EX-08 callback without inReplyTo", checkExamples, ["EX-08"], (d) =>
    deleteAt(d, `${P.example("ApplicationCallbackAccepted")}/fdEnvelope/inReplyTo`),
  );
  mutation("EX-08 webhook with inReplyTo", checkExamples, ["EX-08"], (d) =>
    setAt(d, `${P.example("OnDepositBooked")}/fdEnvelope/inReplyTo`, "2f1d4a77-9ac0-4f52-b0c1-6f7b39a8f201"),
  );
  mutation("EX-09 acknowledgement with an fdEnvelope", checkExamples, ["EX-09"], (d) =>
    setAt(d, "/components/responses/Ack202/content/application~1json/examples/ack/value/fdEnvelope", {
      envelopeVersion: "1.0",
      payloadVersion: "1.0",
      mode: "ASYNC_ACK_CALLBACK",
      originatorRole: "DEPOSIT_ISSUER",
    }),
  );
  it("EX-10 unused example is a warning", () => {
    const d = freshDoc();
    setAt(d, "/components/examples/Orphan", { summary: "x", value: {} });
    const found = checkExamples(d).filter((f) => f.rule === "EX-10");
    assert.equal(found.length, 1);
    assert.equal(found[0]!.severity, "warning");
  });
});

describe("catalogue and enum rules fire", () => {
  const CAT = "/components/schemas/Error/x-fd-error-codes";
  mutation("CAT-01 code range differs from class (the example using it now disagrees)", checkCatalogue, ["CAT-01", "CAT-03"], (d) => setAt(d, `${CAT}/FD-PRODUCT-0007/class`, "PROTOCOL"));
  mutation("CAT-01 unknown reason (also breaks the Error schema and its example)", checkCatalogue, ["CAT-01", "CAT-02", "CAT-03"], (d) => setAt(d, `${CAT}/FD-PRODUCT-0007/reason`, "QUOTE_STALE"));
  mutation("CAT-02 nomination reason catalogued as retryable", checkCatalogue, ["CAT-02"], (d) => setAt(d, `${CAT}/FD-PROTOCOL-0013/retryable`, true));
  mutation("CAT-03 example uses an uncatalogued code", checkCatalogue, ["CAT-03"], (d) =>
    setAt(d, `${P.example("ApplicationCallbackQuoteExpired")}/message/error/code`, "FD-PRODUCT-0099"),
  );
  mutation("CAT-03 example gives a code the wrong class", checkCatalogue, ["CAT-03"], (d) =>
    setAt(d, `${P.example("ApplicationCallbackQuoteExpired")}/message/error/class`, "SERVICING"),
  );
  mutation("CAT-05 one reason under two codes of one class", checkCatalogue, ["CAT-05"], (d) =>
    setAt(d, `${CAT}/FD-PRODUCT-0012`, { class: "PRODUCT", reason: "QUOTE_EXPIRED", retryable: false, meaning: "dup" }),
  );
  mutation("ENM-01 reserved value outside the enum", checkCatalogue, ["ENM-01"], (d) =>
    setAt(d, "/components/schemas/ProductClass/x-fd-reserved-values", ["TAX_SAVER", "NON_CALLABLE", "BULK", "RECURRING", "FLEXI", "SWEEP"]),
  );
  mutation("ENM-01 value both active and reserved", checkCatalogue, ["ENM-01"], (d) =>
    setAt(d, "/components/schemas/ProductClass/x-fd-reserved-values", ["REGULAR", "TAX_SAVER", "NON_CALLABLE", "BULK", "RECURRING", "FLEXI"]),
  );
  mutation("ENM-02 value scope names an unknown role", checkCatalogue, ["ENM-02"], (d) =>
    setAt(d, "/components/schemas/EntityClass/x-fd-value-scope/INDIVIDUAL_MINOR", ["BENEFICIARY"]),
  );
});
