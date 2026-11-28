import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { personalize } from "../src/index.ts";

const template = {
  context: { action: "on_application_create", transaction_id: "APP-OLD" },
  fdEnvelope: { correlation: { applicationId: "APP-OLD", quoteId: "QT-OLD", applicationVersion: 1 } },
  message: { application: { applicationId: "APP-OLD", quoteId: "QT-OLD", version: 1, note: "APP-OLD-suffix" } },
};

describe("personalize", () => {
  const out = personalize(template, { ids: { applicationId: "APP-NEW", quoteId: "QT-NEW" }, applicationVersion: 4, advanceVersion: true }) as typeof template;
  it("replaces the template's identifiers with the request's, exactly", () => {
    assert.equal(out.message.application.applicationId, "APP-NEW");
    assert.equal(out.message.application.quoteId, "QT-NEW");
    assert.equal(out.message.application.note, "APP-OLD-suffix", "only whole values are replaced");
  });
  it("leaves the context alone — the edge owns it", () => assert.equal(out.context.transaction_id, "APP-OLD"));
  it("moves the version on by one after a state change, and keeps correlation in step", () => {
    assert.equal(out.message.application.version, 5);
    assert.equal(out.fdEnvelope.correlation.applicationVersion, 5);
  });
  it("keeps the version on a read", () => {
    const read = personalize(template, { ids: {}, applicationVersion: 4, advanceVersion: false }) as typeof template;
    assert.equal(read.message.application.version, 4);
    assert.equal(read.fdEnvelope.correlation.applicationVersion, 4);
  });
  it("does not change the template it was given", () => assert.equal(template.message.application.applicationId, "APP-OLD"));
});
