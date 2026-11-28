import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { FdValidator, loadSchemaBundle } from "@ondc-fd/fd-schemas";
import { PATTERN_SAMPLES } from "../../../tools/generate/src/templates.ts";
import { loadTemplates } from "../src/index.ts";

const routes = loadRouteTable();
const templates = loadTemplates(undefined, routes.spec.sha256);
const validator = new FdValidator(loadSchemaBundle(undefined, routes.spec.sha256));

describe("the templates", () => {
  it("give every POST a request body and every SYNC action an answer", () => {
    for (const r of routes.routes) {
      const t = templates.templates[r.action]!;
      assert.equal(t.request !== undefined, r.method === "POST", `${r.action} request`);
      assert.equal(t.response !== undefined, r.mode === "SYNC", `${r.action} response`);
    }
  });
  it("all validate against the schema bundle", () => {
    for (const r of routes.routes) {
      const t = templates.templates[r.action]!;
      if (t.request) assert.ok(validator.validateAt(`/actions/${r.action}/request`, t.request.body).valid, `${r.action} request`);
      if (t.response) assert.ok(validator.validateAt(`/actions/${r.action}/response`, t.response.body).valid, `${r.action} response`);
    }
  });
  it("name their action and their sender's role", () => {
    const role: Record<string, string> = { INVESTOR_APP: "INVESTOR_APP", DEPOSIT_ISSUER: "DEPOSIT_ISSUER", INDEX: "NETWORK_ADMIN" };
    for (const r of routes.routes) {
      const t = templates.templates[r.action]!;
      for (const [body, sender] of [[t.request?.body, r.sender], [t.response?.body, r.receiver]] as const) {
        if (!body) continue;
        const b = body as { context: { action: string }; fdEnvelope: { originatorRole: string; mode: string } };
        assert.equal(b.context.action, r.action, r.action);
        assert.equal(b.fdEnvelope.originatorRole, role[sender], `${r.action} originatorRole`);
      }
    }
  });
  it("use an example wherever the spec has one: 22 own requests and 7 own answers", () => {
    const own = (k: "request" | "response") => Object.values(templates.templates).filter((t) => t[k]?.source.startsWith("example:") && !t[k]!.source.includes(" as ")).length;
    assert.equal(own("request"), 22);
    assert.equal(own("response"), 7);
  });
  it("has a pattern sample that matches its pattern, for every pattern", () => {
    for (const [pattern, sample] of Object.entries(PATTERN_SAMPLES)) assert.match(sample, new RegExp(pattern), pattern);
  });
});
