import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkEnvelope,
  ENVELOPE_RULES,
  expectedOriginatorRole,
  loadCatalogue,
  type EnvelopeCheckOptions,
  type Finding,
  type FdRoute,
} from "../src/index.js";
import { example, exampleAction, exampleBindings, inlineExample, ROUTES, SPEC, statusFor, TABLE, type ExampleBinding } from "./helpers.js";

const catalogue = loadCatalogue(SPEC);
const OPTS: EnvelopeCheckOptions = { expectedVersion: TABLE.version, catalogue };

const ACK_EXAMPLE = "/components/responses/Ack202/content/application~1json/examples/ack";
const NACK_EXAMPLE = "/components/responses/Nack/content/application~1json/examples/capabilityNotDeclared";
const GATEWAY_NACK = "/components/responses/GatewayNack/content/application~1json/examples/authenticationFailed";

const rules = (findings: Finding[]) => [...new Set(findings.map((f) => f.rule))].sort();
const check = (body: unknown, action: string, opts: EnvelopeCheckOptions = {}) => checkEnvelope(body, ROUTES.get(action), { ...OPTS, ...opts });

/**
 * Shared components carry worked examples that name one action each, while several
 * operations use them: the ApplicationCallback request body (seven callbacks and the
 * on_application_state_change webhook), Ack202 and Nack. An example is checked on the
 * operation its own context names; on the others it would — rightly — fail
 * `context.action-matches-route` (and, on the webhook, mode and inReplyTo).
 */
const SHARED = new Set([
  "ApplicationCallbackAccepted",
  "ApplicationCallbackQuoteExpired",
  "ApplicationCallbackStaleState",
  "ApplicationCallbackQuoteDigestMismatch",
  "ApplicationCallbackDataMismatch",
  `inline:${ACK_EXAMPLE}`,
  `inline:${NACK_EXAMPLE}`,
]);

describe("every worked example passes checkEnvelope for its operation", () => {
  const bindings = exampleBindings();
  const home = (b: ExampleBinding) => exampleAction(b.value) === undefined || exampleAction(b.value) === b.route.action;
  const checked = bindings.filter(home);
  const label = (b: ExampleBinding) => `${b.id} as ${b.route.action} ${b.leg}${b.status ? ` ${b.status}` : ""}`;

  it.each(checked.map((b) => [label(b), b] as const))("%s", (_, b) => {
    const opts: EnvelopeCheckOptions = { ...OPTS, leg: b.leg };
    const status = statusFor(b);
    if (status !== undefined) opts.httpStatus = status;
    expect(checkEnvelope(b.value, b.route, opts)).toEqual([]);
  });

  it("checks every worked example at least once", () => {
    const all = new Set(bindings.map((b) => b.id));
    const covered = new Set(checked.map((b) => b.id));
    expect([...all].filter((id) => !covered.has(id))).toEqual([]);
    expect(covered.size).toBeGreaterThanOrEqual(70);
  });

  it("only skips the shared examples on operations other than their own", () => {
    const skipped = bindings.filter((b) => !home(b));
    expect([...new Set(skipped.map((b) => b.id))].filter((id) => !SHARED.has(id))).toEqual([]);
    // …and on those a request body or an ACK fails for the reason given above. A NACK may
    // echo the very context it rejects, so its echoed action is not checked.
    for (const b of skipped) {
      const found = rules(checkEnvelope(b.value, b.route, { ...OPTS, leg: b.leg }));
      const status = (b.value as { message?: { ack?: { status?: string } } }).message?.ack?.status;
      if (b.leg === "request") expect(found, label(b)).toContain("context.action-matches-route");
      else if (status === "ACK") expect(found, label(b)).toEqual(["ack.echo-action"]);
      else expect(found, label(b)).toEqual([]);
    }
  });

  it("has no worked request body of on_application_state_change itself", () => {
    const own = bindings.filter((b) => b.route.action === "on_application_state_change" && b.leg === "request");
    expect(own.length).toBe(5);
    expect(own.some(home)).toBe(false);
  });
});

/** The ONDC context and acknowledgement must-fail payloads of spec/validate_examples.py, ported. */
describe("the spec's must-fail payloads (validate_examples.py)", () => {
  const cases: { name: string; action: string; base: () => Record<string, any>; defect: (b: Record<string, any>) => void; leg?: "request" | "response"; expect: string }[] = [
    { name: "a body without its ONDC context", action: "quote_request", base: () => example("QuoteRequest"), defect: (b) => delete b.context, expect: "body.layers" },
    { name: "a context version with a pre-release label, which the ONDC gateway rejects", action: "quote_request", base: () => example("QuoteRequest"), defect: (b) => (b.context.version = "0.1.4-draft"), expect: "context.version-format" },
    { name: "an action name with a dot, which the ONDC gateway reads as a file extension", action: "quote_request", base: () => example("QuoteRequest"), defect: (b) => (b.context.action = "quote.request"), expect: "context.action-format" },
    { name: "a plain-http callback URI", action: "quote_request", base: () => example("QuoteRequest"), defect: (b) => (b.context.bap_uri = "http://fd.exampledistributor.in/fd/v0.1/callbacks"), expect: "context.uri-https" },
    { name: "a quote request that names no issuer", action: "quote_request", base: () => example("QuoteRequest"), defect: (b) => { delete b.context.bpp_id; delete b.context.bpp_uri; }, expect: "context.bpp-required" },
    { name: "a discovery query naming an issuer without its URI", action: "discovery_schemes_query", base: () => example("DiscoveryQueryRequest"), defect: (b) => (b.context.bpp_id = "fd.examplebank.in"), expect: "context.bpp-pair" },
    { name: "an ACK that carries an error", action: "servicing_request_create", leg: "response", base: () => inlineExample(NACK_EXAMPLE), defect: (b) => (b.message.ack.status = "ACK"), expect: "ack.error-presence" },
    { name: "a NACK without its error", action: "servicing_request_create", leg: "response", base: () => inlineExample(NACK_EXAMPLE), defect: (b) => delete b.error, expect: "ack.error-presence" },
    { name: "a gateway error whose code is not five digits", action: "quote_request", leg: "response", base: () => inlineExample(GATEWAY_NACK), defect: (b) => (b.error.code = "FD-GW-1"), expect: "ack.error-shape" },
    { name: "a request sent in the issuer's role, which the gateway would return to the issuer", action: "party_submit", base: () => example("SubmitPartiesRequest"), defect: (b) => (b.fdEnvelope.originatorRole = "DEPOSIT_ISSUER"), expect: "envelope.originator-role" },
    { name: "a callback sent in the investor app's role, which the gateway would return to the app", action: "on_application_create", base: () => example("ApplicationCallbackAccepted"), defect: (b) => (b.fdEnvelope.originatorRole = "INVESTOR_APP"), expect: "envelope.originator-role" },
  ];

  it.each(cases.map((c) => [c.name, c] as const))("%s", (_, c) => {
    const leg = c.leg ?? "request";
    const base = c.base();
    expect(check(base, c.action, { leg }), "the unmodified base must pass").toEqual([]);
    c.defect(base);
    expect(rules(check(base, c.action, { leg }))).toContain(c.expect);
  });
});

/** testing.md scenarios 47–58 and the rest of ENVELOPE_RULES, one defect at a time. */
describe("envelope rules", () => {
  const confirm = ROUTES.match("POST", "/applications/APP-EXAPP-2026-0917-004412/confirm");

  it("47–50: a dotted action also fails the route; a version label, http URIs and a lone bpp_id are refused", () => {
    const body = example("QuoteRequest");
    body.context.action = "quote.request";
    expect(rules(check(body, "quote_request"))).toEqual(["context.action-format", "context.action-matches-route"]);
    const broadcast = example("DiscoveryQueryRequest");
    expect(check(broadcast, "discovery_schemes_query")).toEqual([]);
    const lone = example("QuoteRequest");
    delete lone.context.bpp_uri;
    expect(rules(check(lone, "quote_request"))).toEqual(["context.bpp-pair", "context.bpp-required"]);
  });

  it("51: a POST to /applications/{id}/confirm carrying application_cancel", () => {
    expect(confirm?.route.action).toBe("application_confirm");
    const body = example("InstructPaymentRequest");
    body.context.action = "application_cancel";
    const findings = checkEnvelope(body, confirm!.route, { ...OPTS, pathParams: confirm!.params });
    expect(rules(findings)).toEqual(["context.action-matches-route"]);
  });

  it("names the rule, the route's requirement IDs, the message and the field", () => {
    const body = example("SubmitPartiesRequest");
    delete body.fdEnvelope.correlation.applicationVersion;
    const [finding] = check(body, "party_submit");
    expect(finding).toEqual({
      rule: "correlation.application-version-guard",
      requirementIds: ROUTES.get("party_submit").requirements,
      errorCode: "FD-PROTOCOL-0011",
      fieldPath: "/fdEnvelope/correlation/applicationVersion",
      messageId: body.context.message_id,
      action: "party_submit",
      detail: expect.stringContaining("version-guarded"),
    });
    expect(check(body, "party_submit", { requirementIds: ["X-1"] })[0]?.requirementIds).toEqual(["X-1"]);
  });

  it("checks the context's required members and formats", () => {
    const body = example("QuoteRequest");
    delete body.context.message_id;
    body.context.transaction_id = "not-a-uuid";
    body.context.timestamp = "17-09-2026 10:18";
    body.context.ttl = "30 seconds";
    body.context.domain = "ONDC:FIS14";
    body.context.location = { country: { code: "IND" } };
    body.context.bap_id = "https://fd.exampledistributor.in";
    expect(rules(check(body, "quote_request"))).toEqual([
      "context.domain",
      "context.id-format",
      "context.location",
      "context.required",
      "context.timestamp-format",
      "context.ttl-format",
    ]);
  });

  it("holds context.version to the table's release when given", () => {
    const body = example("QuoteRequest");
    body.context.version = "0.1.3";
    expect(rules(check(body, "quote_request"))).toEqual(["context.version-release"]);
    expect(checkEnvelope(body, ROUTES.get("quote_request"))).toEqual([]);
  });

  it("checks the fdEnvelope: required members, version and mode", () => {
    const body = example("QuoteRequest");
    body.fdEnvelope.envelopeVersion = "2.0";
    body.fdEnvelope.mode = "ASYNC_ACK_CALLBACK";
    delete body.fdEnvelope.payloadVersion;
    expect(rules(check(body, "quote_request"))).toEqual(["envelope.mode-matches-route", "envelope.required", "envelope.version"]);
    const list = example("QuoteRequest");
    list.fdEnvelope.correlation = ["QT-1"];
    expect(rules(check(list, "quote_request"))).toEqual(["envelope.correlation-shape"]);
  });

  it("56/58: one direction per action — grievance_update and sla_escalation come from the investor app", () => {
    const update = example("GrievanceUpdateAcceptResolution");
    expect(check(update, "grievance_update")).toEqual([]);
    update.fdEnvelope.originatorRole = "DEPOSIT_ISSUER";
    expect(rules(check(update, "grievance_update"))).toEqual(["envelope.originator-role"]);

    const escalation = example("QuoteRequest");
    escalation.context.action = "sla_escalation";
    escalation.fdEnvelope.mode = "WEBHOOK";
    escalation.message = { subjectRef: "APP-1", subjectType: "APPLICATION", state: "FUNDED", obligedParty: "N-02 DEPOSIT_ISSUER", slaDeadline: "2026-09-18T10:00:00.000+05:30", breachedAt: "2026-09-18T10:00:01.000+05:30" };
    expect(check(escalation, "sla_escalation")).toEqual([]);
    expect(expectedOriginatorRole(ROUTES.get("sla_escalation"), "request")).toBe("INVESTOR_APP");
    escalation.fdEnvelope.originatorRole = "DEPOSIT_ISSUER";
    expect(rules(check(escalation, "sla_escalation"))).toEqual(["envelope.originator-role"]);
  });

  it("a SYNC response comes from the callee: the issuer, or NETWORK_ADMIN for the index", () => {
    expect(expectedOriginatorRole(ROUTES.get("quote_request"), "response")).toBe("DEPOSIT_ISSUER");
    expect(expectedOriginatorRole(ROUTES.get("discovery_schemes_query"), "response")).toBe("NETWORK_ADMIN");
    const response = example("QuoteResponse");
    response.fdEnvelope.originatorRole = "INVESTOR_APP";
    expect(rules(check(response, "quote_request", { leg: "response" }))).toEqual(["envelope.originator-role"]);
  });

  it("a callback names its request in inReplyTo; a webhook carries none", () => {
    const callback = example("ApplicationCallbackAccepted");
    delete callback.fdEnvelope.inReplyTo;
    expect(rules(check(callback, "on_application_create"))).toEqual(["envelope.callback-in-reply-to"]);
    callback.fdEnvelope.inReplyTo = "application_create";
    expect(rules(check(callback, "on_application_create"))).toEqual(["envelope.callback-in-reply-to"]);

    const webhook = example("OnDepositBooked");
    webhook.fdEnvelope.inReplyTo = "2f1d4a77-9ac0-4f52-b0c1-6f7b39a8f201";
    expect(rules(check(webhook, "on_deposit_booked"))).toEqual(["envelope.webhook-no-in-reply-to"]);
  });

  it("a SYNC response's inReplyTo is the request id it echoes", () => {
    const response = example("QuoteResponse");
    response.fdEnvelope.inReplyTo = "00000000-0000-4000-8000-000000000000";
    expect(rules(check(response, "quote_request", { leg: "response" }))).toEqual(["envelope.sync-in-reply-to"]);
  });

  it("a message about an application names it, consistently with the body and the path", () => {
    const parties = example("SubmitPartiesRequest");
    delete parties.fdEnvelope.correlation.applicationId;
    expect(rules(check(parties, "party_submit"))).toEqual(["correlation.application-id"]);

    const create = example("CreateApplicationRequest");
    create.fdEnvelope.correlation.applicationId = "APP-OTHER";
    expect(rules(check(create, "application_create"))).toEqual(["correlation.application-id-consistent"]);

    const onPath = example("SubmitPartiesRequest");
    expect(check(onPath, "party_submit", { pathParams: { applicationId: "APP-EXAPP-2026-0917-004412" } })).toEqual([]);
    expect(rules(check(onPath, "party_submit", { pathParams: { applicationId: "APP-ELSEWHERE" } }))).toEqual(["correlation.application-id-consistent"]);
  });

  it("an issuer message carrying an application states its version, in both places, the same", () => {
    const kyc = example("OnKycStatusCompleted");
    delete kyc.fdEnvelope.correlation.applicationVersion;
    expect(rules(check(kyc, "on_kyc_status"))).toEqual(["correlation.application-version-issuer"]);
    const mismatch = example("OnKycStatusCompleted");
    mismatch.fdEnvelope.correlation.applicationVersion = 8;
    expect(check(mismatch, "on_kyc_status").map((f) => f.detail)).toEqual(["correlation.applicationVersion 8 is not message.application.version 9"]);
    const unversioned = example("ApplicationCallbackAccepted");
    delete unversioned.message.application.version;
    expect(rules(check(unversioned, "on_application_create"))).toEqual(["correlation.application-version-issuer"]);
  });

  it("a GET read has no body", () => {
    expect(check(undefined, "deposit_read")).toEqual([]);
    expect(check({}, "deposit_read")).toEqual([]);
    expect(rules(check(example("QuoteRequest"), "deposit_read"))).toEqual(["body.get-has-no-body"]);
    expect(check(example("ReadDepositResponse"), "deposit_read", { leg: "response", httpStatus: 200 })).toEqual([]);
  });

  it("refuses something that is not a body, and an acknowledgement where a body is due", () => {
    expect(rules(check("text", "quote_request"))).toEqual(["body.object"]);
    expect(rules(check(inlineExample(ACK_EXAMPLE), "application_create"))).toEqual(["body.unexpected-ack"]);
  });
});

describe("acknowledgements", () => {
  const ack = () => inlineExample(ACK_EXAMPLE);

  it("53: an accepted async request is HTTP 202 with an ACK, the context echoed, and nothing else", () => {
    expect(check(ack(), "application_create", { leg: "response", httpStatus: 202 })).toEqual([]);
    expect(rules(check(ack(), "application_create", { leg: "response", httpStatus: 200 }))).toEqual(["http.status"]);
    const withEnvelope = ack();
    withEnvelope.fdEnvelope = example("CreateApplicationRequest").fdEnvelope;
    expect(rules(check(withEnvelope, "application_create", { leg: "response" }))).toEqual(["ack.no-fd-envelope"]);
    const withData = ack();
    withData.message.application = { applicationId: "APP-1" };
    expect(rules(check(withData, "application_create", { leg: "response" }))).toEqual(["ack.shape"]);
    const noContext = ack();
    delete noContext.context;
    expect(rules(check(noContext, "application_create", { leg: "response" }))).toEqual(["ack.context"]);
    const bad = ack();
    bad.message.ack.status = "OK";
    expect(rules(check(bad, "application_create", { leg: "response" }))).toEqual(["ack.shape"]);
  });

  it("an ACK echoes the context it acknowledges", () => {
    expect(rules(check(ack(), "party_submit", { leg: "response" }))).toEqual(["ack.echo-action"]);
  });

  it("a callback or webhook is answered with an ACK on HTTP 200, never a business body", () => {
    const received = ack();
    received.context = example("OnDepositBooked").context;
    expect(check(received, "on_deposit_booked", { leg: "response", httpStatus: 200 })).toEqual([]);
    expect(rules(check(received, "on_deposit_booked", { leg: "response", httpStatus: 202 }))).toEqual(["http.status"]);
    expect(rules(check(example("ApplicationCallbackAccepted"), "application_create", { leg: "response" }))).toEqual(["response.expect-ack"]);
  });

  it("54: a rejected SYNC request is HTTP 200 with a NACK carrying the FD Error", () => {
    const nack = example("PreviewRejectedWithdrawalBelowMinimum");
    expect(check(nack, "servicing_request_preview", { leg: "response", httpStatus: 200 })).toEqual([]);
    expect(rules(check(nack, "servicing_request_preview", { leg: "response", httpStatus: 400 }))).toEqual(["http.status"]);
  });

  it("a SYNC action is never answered with a bare ACK — except the gateway's broadcast ACK", () => {
    const quoteAck = ack();
    quoteAck.context = example("QuoteRequest").context;
    expect(rules(check(quoteAck, "quote_request", { leg: "response" }))).toEqual(["ack.sync-reply"]);
    const broadcastAck = ack();
    broadcastAck.context = example("DiscoveryQueryRequest").context;
    expect(check(broadcastAck, "discovery_schemes_query", { leg: "response", httpStatus: 200 })).toEqual([]);
  });

  it("55: a gateway NACK may omit context and travel with a gateway status", () => {
    for (const status of [200, 401, 413, 499, 503, 504]) {
      expect(check(inlineExample(GATEWAY_NACK), "payment_instruct", { leg: "response", httpStatus: status })).toEqual([]);
    }
    expect(rules(check(inlineExample(GATEWAY_NACK), "payment_instruct", { leg: "response", httpStatus: 500 }))).toEqual(["http.status"]);
  });

  it("a callee's NACK to an async action is PROTOCOL or PARTICIPANT class", () => {
    const nack = inlineExample(NACK_EXAMPLE);
    nack.error = catalogue.makeError("FD-PRODUCT-0007", { obligedParty: "N-01 INVESTOR_APP" });
    expect(rules(check(nack, "servicing_request_create", { leg: "response" }))).toEqual(["ack.async-nack-class"]);
  });

  it("checks a NACK's FD Error against the catalogue when one is given", () => {
    const nack = inlineExample(NACK_EXAMPLE);
    nack.error.code = "FD-PARTICIPANT-0001";
    expect(rules(check(nack, "servicing_request_create", { leg: "response" }))).toEqual(["ack.error-catalogue"]);
    expect(checkEnvelope(nack, ROUTES.get("servicing_request_create"), { leg: "response" })).toEqual([]);
    nack.error = { message: "no" };
    expect(rules(check(nack, "servicing_request_create", { leg: "response" }))).toEqual(["ack.error-shape"]);
  });
});

describe("ENVELOPE_RULES", () => {
  it("documents every rule a finding can carry, and every rule is exercised in this file", () => {
    const ids = Object.keys(ENVELOPE_RULES);
    expect(ids).toHaveLength(41);
    const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
    for (const id of ids) {
      expect(ENVELOPE_RULES[id as keyof typeof ENVELOPE_RULES].length).toBeGreaterThan(10);
      expect(source.split(`"${id}"`).length - 1, id).toBeGreaterThanOrEqual(1);
    }
  });

  it("refuses a version guard it does not know rather than ignoring it", () => {
    const route: FdRoute = { ...ROUTES.get("party_submit"), versionGuard: "deposit" };
    expect(rules(checkEnvelope(example("SubmitPartiesRequest"), route, OPTS))).toEqual(["route.unknown-version-guard"]);
  });
});
