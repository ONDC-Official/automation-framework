import { describe, expect, it } from "vitest";
import { actionOf, requirementMapFromSpec, requirementsTouched, specOperations, type SpecDocument } from "../src/index.js";
import { SPEC, SPEC_TEXT } from "./helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tests mutate the spec freely
type Doc = Record<string, any>;

const ALL = requirementMapFromSpec(SPEC).requirementIds;
const map = requirementMapFromSpec(SPEC);

function mutated(change: (doc: Doc) => void): SpecDocument {
  const doc = structuredClone(SPEC) as Doc;
  change(doc);
  return doc;
}

function touched(change: (doc: Doc) => void) {
  return requirementsTouched(SPEC, mutated(change));
}

/** The requirement IDs of these actions, a callback answering for its request's. */
function idsOf(...actions: string[]): string[] {
  return [...new Set(actions.flatMap((a) => map.requirementsFor(a, { inheritFromRequest: true })))].sort();
}

/** The operation object of an action, in a mutable copy. */
function op(doc: Doc, action: string): Doc {
  const found = specOperations(doc).find((o) => actionOf(o) === action);
  if (!found) throw new Error(`no ${action}`);
  return found.op;
}

const CONFIRM = "/applications/{applicationId}/confirm";

describe("requirementsTouched: editorial", () => {
  it("finds nothing between a spec and itself, as text or as an object", () => {
    expect(requirementsTouched(SPEC_TEXT, SPEC)).toEqual({ scope: "editorial", requirementIds: [], reasons: ["editorial: the specs are identical"] });
  });

  it("is editorial when only description, summary, title, example or examples text changes", () => {
    const result = touched((d) => {
      d.info.description = "rewritten";
      d.info.title = "Another title";
      d.info.summary = "another summary";
      d.paths["/quotes"].post.summary = "Ask for a quote";
      d.paths["/quotes"].post.description = "A new description.";
      d.components.schemas.Quote.title = "The quote";
      d.components.schemas.Quote.description = "Changed.";
      d.components.schemas.Nomination.properties.nominees.description = "Changed too.";
      d.components.schemas.Money.examples = [{ value: "1.00", currency: "INR" }];
      d.components.schemas.Money.example = { value: "2.00", currency: "INR" };
      const first = Object.keys(d.components.examples)[0] as string;
      d.components.examples[first].value = { changed: true };
      d.components.examples.Brand_New = { summary: "new", value: {} };
      d.components.securitySchemes.ondcSignature.description = "Prose only.";
      d.webhooks.on_deposit_booked.post.summary = "Booked!";
      d.tags[0].description = "Tag prose.";
      d.externalDocs.description = "Docs.";
      d["x-fd-action-groups"].description = "Groups prose.";
    });
    expect(result).toEqual({ scope: "editorial", requirementIds: [], reasons: ["editorial: only description, summary, example(s), title or documentation metadata changed"] });
  });

  it("treats documentation metadata as editorial: tags, externalDocs, info's contact and source documents, a pre-release label", () => {
    const result = touched((d) => {
      d.tags.push({ name: "Extra" });
      d.externalDocs.url = "https://example.org/prd";
      d.info.contact.name = "Someone else";
      d.info["x-fd-source-documents"].push("another.md");
      d.info["x-fd-open-decisions"]["D-99"] = "A new open question";
      d.info.version = "0.1.4"; // was 0.1.4-draft: the release, and so context.version, is unchanged
    });
    expect(result.scope).toBe("editorial");
  });

  it("is not editorial when a property named description, title or summary changes", () => {
    const result = touched((d) => {
      d.components.schemas.Grievance.properties.description.maxLength = 500;
    });
    expect(result.scope).toBe("scoped");
    expect(result.reasons[0]).toContain("/components/schemas/Grievance/properties/description/maxLength");
    const removed = touched((d) => {
      delete d.components.schemas.ActionRequired.properties.description;
    });
    expect(removed.scope).not.toBe("editorial");
  });

  it("is not editorial when an enum or a default holds such words", () => {
    const result = touched((d) => {
      d.components.schemas.GrievanceCategory.enum.push("title");
    });
    expect(result.scope).toBe("scoped");
  });
});

describe("requirementsTouched: full", () => {
  const cases: [string, (d: Doc) => void, RegExp][] = [
    ["Context", (d) => d.components.schemas.Context.required.push("extra"), /Context changed/],
    ["a Context member's pattern", (d) => (d.components.schemas.Context.properties.ttl.pattern = "^P.*$"), /Context changed/],
    ["FdEnvelope", (d) => (d.components.schemas.FdEnvelope.properties.extra = { type: "string" }), /FdEnvelope changed/],
    ["a schema FdEnvelope reaches (Correlation)", (d) => (d.components.schemas.Correlation.properties.extra = { type: "string" }), /Correlation changed/],
    ["a schema Context reaches (Timestamp)", (d) => (d.components.schemas.Timestamp.format = "date"), /Timestamp changed/],
    ["Ack", (d) => (d.components.schemas.Ack.properties.extra = { type: "string" }), /Ack changed/],
    ["the Nack response", (d) => (d.components.responses.Nack.headers = { "X-Extra": { schema: { type: "string" } } }), /Nack changed/],
    ["the Ack202 response", (d) => (d.components.responses.Ack202.headers = { "X-Extra": { schema: { type: "string" } } }), /Ack202 changed/],
    ["Error", (d) => d.components.schemas.Error.required.push("extra"), /Error changed/],
    ["an enum Error reaches (ErrorClass)", (d) => d.components.schemas.ErrorClass.enum.push("NEW_CLASS"), /ErrorClass changed/],
    ["GatewayError", (d) => (d.components.schemas.GatewayError.properties.extra = { type: "string" }), /GatewayError changed/],
    [
      "x-fd-error-codes",
      (d) => {
        const codes = d.components.schemas.Error["x-fd-error-codes"];
        codes["FD-PROTOCOL-9999"] = { ...codes[Object.keys(codes)[0] as string] };
      },
      /error catalogue/,
    ],
    [
      "x-fd-error-codes, moved elsewhere",
      (d) => {
        d.components["x-fd-error-codes"] = d.components.schemas.Error["x-fd-error-codes"];
        delete d.components.schemas.Error["x-fd-error-codes"];
      },
      /error catalogue/,
    ],
    ["the security scheme", (d) => (d.components.securitySchemes.ondcSignature.name = "X-Signature"), /signing \(components\.securitySchemes\)/],
    ["the top-level security", (d) => (d.security = []), /signing \(security\)/],
    ["an operation's security", (d) => (d.paths["/quotes"].post.security = []), /signing \(an operation's security\)/],
    ["the X-Gateway-Authorization parameter", (d) => (d.components.parameters.GatewayAuthorization.required = true), /GatewayAuthorization changed/],
    [
      "X-Gateway-Authorization dropped from one operation",
      (d) => (d.paths["/quotes"].post.parameters = d.paths["/quotes"].post.parameters.filter((p: Doc) => !String(p.$ref).endsWith("GatewayAuthorization"))),
      /X-Gateway-Authorization/,
    ],
    [
      "a body's fdEnvelope member",
      (d) => (op(d, "on_application_confirm").requestBody = { $ref: "#/components/requestBodies/ApplicationCallback" }) && (d.components.requestBodies.ApplicationCallback.content["application/json"].schema.properties.fdEnvelope = { type: "object" }),
      /fdEnvelope member changed/,
    ],
    ["the release", (d) => (d.info.version = "0.1.5-draft"), /the release, and so context\.version, changed: 0\.1\.4 → 0\.1\.5/],
    ["the envelope version", (d) => (d.info["x-fd-envelope-version"] = "1.1"), /info\.x-fd-envelope-version/],
    ["the payload version", (d) => (d.info["x-fd-payload-version"] = "1.1"), /info\.x-fd-payload-version/],
    ["the servers", (d) => (d.servers[0].url = "https://{subscriberUrl}/fd/v0.2"), /servers/],
    ["the action groups", (d) => d["x-fd-action-groups"].values.push("PAYMENTS"), /unclassified change \(x-fd-action-groups\)/],
    ["the openapi version", (d) => (d.openapi = "3.1.1"), /unclassified change \(openapi\)/],
  ];

  for (const [name, change, reason] of cases) {
    it(`re-runs everything for a change to ${name}`, () => {
      const result = touched(change);
      expect(result.scope).toBe("full");
      expect(result.requirementIds).toEqual(ALL);
      expect(result.reasons.some((r) => r.startsWith("full: ") && reason.test(r)), result.reasons.join("\n")).toBe(true);
    });
  }

  it("re-runs everything when a body's context member stops referring to Context", () => {
    const result = touched((d) => {
      const schema = d.paths["/quotes"].post.requestBody.content["application/json"].schema;
      const holder = schema.properties ? schema : schema.allOf?.find((s: Doc) => s.properties?.context);
      holder.properties.context = { type: "object" };
    });
    expect(result.scope).toBe("full");
  });

  it("lists every subject, the full ones first", () => {
    const result = touched((d) => {
      d.paths["/quotes"].post["x-fd-sla"] = "P95 ≤ 1s";
      d.components.schemas.Context.required.push("extra");
    });
    expect(result.scope).toBe("full");
    expect(result.reasons[0]).toMatch(/^full: Context changed/);
    expect(result.reasons[1]).toMatch(/^scoped: operation quote_request changed/);
  });

  it("includes the requirement IDs of both specs", () => {
    const result = touched((d) => {
      d.components.schemas.Context.required.push("extra");
      op(d, "quote_request")["x-fd-requirements"].push("FD-NEW-01");
    });
    expect(result.requirementIds).toEqual([...ALL, "FD-NEW-01"].sort());
  });
});

describe("requirementsTouched: scoped", () => {
  it("scopes a change to an operation to its requirement IDs", () => {
    const result = touched((d) => {
      d.paths["/quotes"].post["x-fd-sla"] = "P95 ≤ 1s";
    });
    expect(result).toEqual({
      scope: "scoped",
      requirementIds: idsOf("quote_request"),
      reasons: ["scoped: operation quote_request changed (/paths/~1quotes/post/x-fd-sla)"],
    });
  });

  it("scopes a change to a callback to the requirement IDs of the request it answers", () => {
    const result = touched((d) => {
      op(d, "on_application_confirm")["x-fd-extra"] = true;
    });
    expect(result.scope).toBe("scoped");
    expect(result.requirementIds).toEqual(idsOf("application_confirm"));
    expect(result.reasons[0]).toMatch(/^scoped: operation on_application_confirm changed/);
  });

  it("scopes a change to a webhook to its own requirement IDs", () => {
    const result = touched((d) => {
      d.webhooks.on_refund_status.post["x-fd-extra"] = true;
    });
    expect(result.requirementIds).toEqual(idsOf("on_refund_status"));
  });

  it("scopes a path-level change to every operation of the path", () => {
    const result = touched((d) => {
      d.paths[CONFIRM].parameters.push({ name: "x", in: "query", schema: { type: "string" } });
    });
    expect(result.scope).toBe("scoped");
    expect(result.requirementIds).toEqual(idsOf("application_confirm"));
    // Replacing the path's parameters drops its X-Gateway-Authorization: signing, so full.
    const replaced = touched((d) => {
      d.paths[CONFIRM].parameters = [{ $ref: "#/components/parameters/ApplicationId" }];
    });
    expect(replaced.scope).toBe("full");
    expect(replaced.reasons[0]).toMatch(/X-Gateway-Authorization/);
  });

  it("follows $refs transitively to the operations that reach a changed schema", () => {
    // GrievanceCategory ← Grievance ← the grievance operations, and nothing else.
    const result = touched((d) => {
      d.components.schemas.GrievanceCategory.enum.push("NEW_CATEGORY");
    });
    expect(result.scope).toBe("scoped");
    expect(result.reasons).toEqual([
      "scoped: GrievanceCategory changed, reached by grievance_raise, grievance_read, on_grievance_raise, on_grievance_status, on_grievance_update (/components/schemas/GrievanceCategory/enum)",
    ]);
    expect(result.requirementIds).toEqual(idsOf("grievance_raise", "grievance_read", "on_grievance_status", "grievance_update"));
    expect(result.requirementIds).not.toContain("FD-PRD-09");
  });

  it("scopes a schema one operation reaches to that operation", () => {
    const result = touched((d) => {
      d.components.schemas.DiscoveryFilters.properties.extra = { type: "string" };
    });
    expect(result.requirementIds).toEqual(idsOf("discovery_schemes_query"));
  });

  it("scopes a shared path parameter to the operations that use it", () => {
    const result = touched((d) => {
      d.components.parameters.ApplicationId.schema.maxLength = 64;
    });
    expect(result.scope).toBe("scoped");
    expect(result.reasons[0]).toContain("application_confirm");
    expect(result.reasons[0]).not.toContain("quote_request");
    expect(result.requirementIds).toEqual(expect.arrayContaining(idsOf("application_confirm", "party_submit")));
  });

  it("scopes an added operation to its requirement IDs", () => {
    const result = touched((d) => {
      d.paths["/quotes/batch"] = structuredClone(d.paths["/quotes"]);
      d.paths["/quotes/batch"].post["x-fd-action"] = "quote_batch_request";
      d.paths["/quotes/batch"].post["x-fd-requirements"] = ["FD-PRD-09", "FD-NEW-02"];
    });
    expect(result).toEqual({ scope: "scoped", requirementIds: ["FD-NEW-02", "FD-PRD-09"], reasons: ["scoped: operation quote_batch_request changed (/paths/~1quotes~1batch)"] });
  });

  it("scopes a removed operation to the requirement IDs it had", () => {
    const result = touched((d) => {
      delete d.paths["/quotes/{quoteId}"];
    });
    expect(result.scope).toBe("scoped");
    expect(result.requirementIds).toEqual(idsOf("quote_read"));
  });

  it("takes the requirement IDs of both specs when an operation's x-fd-requirements change", () => {
    const result = touched((d) => {
      op(d, "quote_request")["x-fd-requirements"] = ["FD-PRD-09", "FD-NEW-03"];
    });
    expect(result.requirementIds).toEqual([...new Set([...idsOf("quote_request"), "FD-NEW-03"])].sort());
  });

  it("names both actions when an operation is renamed", () => {
    const result = touched((d) => {
      op(d, "quote_read")["x-fd-action"] = "quote_get";
    });
    expect(result.reasons[0]).toMatch(/^scoped: operation quote_get, quote_read changed/);
    expect(result.requirementIds).toEqual(idsOf("quote_read"));
  });

  it("scopes a change to a component no operation reaches to no requirement", () => {
    const result = touched((d) => {
      d.components.schemas.Unused = { type: "string" };
    });
    expect(result).toEqual({ scope: "scoped", requirementIds: [], reasons: ["scoped: Unused changed, reached by no operation (/components/schemas/Unused)"] });
  });

  it("merges the IDs of several scoped changes", () => {
    const result = touched((d) => {
      d.paths["/quotes"].post["x-fd-sla"] = "P95 ≤ 1s";
      d.webhooks.on_refund_status.post["x-fd-extra"] = true;
    });
    expect(result.scope).toBe("scoped");
    expect(result.requirementIds).toEqual(idsOf("quote_request", "on_refund_status"));
    expect(result.reasons).toHaveLength(2);
  });
});
