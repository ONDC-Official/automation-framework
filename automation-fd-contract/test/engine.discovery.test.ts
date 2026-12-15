import { describe, expect, it } from "vitest";
import { createEngine, isAcknowledgement, type FdEngine, type FdState, type Inbound } from "../src/index.js";
import { example, SPEC } from "./helpers.js";
import { APP, BANK, Clock, INDEX, uuids } from "./journey.js";
import { schemaErrors } from "./schema.js";

/** The workbench as the catalog index; an engine as the investor app under test. */
function setup() {
  const clock = new Clock();
  const uuid = uuids();
  const index = createEngine({ spec: SPEC, identity: INDEX, role: "NETWORK_ADMIN", clock: clock.now, uuid });
  const app = createEngine({ spec: SPEC, identity: APP, role: "INVESTOR_APP", counterparty: BANK, clock: clock.now, uuid, keyLookup: async () => "" });
  return { index, app, sides: { index: index.initialState(), app: app.initialState() } as { index: FdState; app: FdState } };
}

async function ask(index: FdEngine, app: FdEngine, sides: { index: FdState; app: FdState }, action: string, userInputs: Record<string, unknown> = {}, broadcast = false) {
  const request = await app.draft(sides.app, broadcast ? { action, userInputs } : { action, userInputs, counterparty: INDEX });
  sides.app = app.sent(request.state, { action, body: request.body, pathParams: request.pathParams });
  const route = index.routes.get(action);
  const inbound: Inbound = { body: request.body, action, method: route.method, pathParams: request.pathParams };
  const seen = await index.observe(sides.index, inbound);
  const answer = await index.draft(seen.state, { action, answering: inbound });
  sides.index = index.sent(answer.state, { action, body: answer.body, pathParams: answer.pathParams, httpStatus: answer.httpStatus as number });
  const judged = await app.observe(sides.app, { body: answer.body, action, httpStatus: answer.httpStatus as number });
  sides.app = judged.state;
  if (!isAcknowledgement(answer.body)) expect(schemaErrors(action, "response", answer.body)).toEqual([]);
  return { request, seen, answer, judged };
}

describe("the workbench as the catalog index (NETWORK_ADMIN)", () => {
  it("answers the worked broadcast query with the worked results, ranked on effective yield", async () => {
    const { index, app, sides } = setup();
    const x = await ask(index, app, sides, "discovery_schemes_query", { filters: example("DiscoveryQueryRequest").message.filters }, true);
    expect(x.request.body.context.bpp_id).toBeUndefined(); // a broadcast
    expect(schemaErrors("discovery_schemes_query", "request", x.request.body)).toEqual([]);
    expect(x.seen.findings).toEqual([]);
    expect(x.answer.httpStatus).toBe(200);
    expect(x.answer.body.message).toEqual({ results: example("DiscoveryQueryResponse").message.results, totalCount: 2, indexAsOf: example("DiscoveryQueryResponse").message.indexAsOf });
    expect(x.answer.body.fdEnvelope).toMatchObject({ originatorRole: "NETWORK_ADMIN", mode: "SYNC", inReplyTo: x.request.body.context.message_id });
    expect(x.answer.body.context.message_id).toBe(x.request.body.context.message_id);
    expect(x.judged.findings).toEqual([]);
  });

  it("takes a query addressed to the index too, and narrows on the filters and orders on the requested sort", async () => {
    const { index, app, sides } = setup();
    const scb = await ask(index, app, sides, "discovery_schemes_query", { filters: { issuerLicenceTypes: ["SCB"] } });
    expect(scb.answer.body.message.results.map((r: { issuerSubscriberId: string }) => r.issuerSubscriberId)).toEqual(["fd.examplebank.in"]);
    const none = await ask(index, app, sides, "discovery_schemes_query", { filters: { minimumInterestRate: { value: "9.00", basis: "PER_ANNUM" } } });
    expect(none.answer.body.message).toMatchObject({ results: [], totalCount: 0 });
    const byName = await ask(index, app, sides, "discovery_schemes_query", { filters: {}, sort: "ISSUER_NAME_ASC" });
    expect(byName.answer.body.message.results.map((r: { issuerName: string }) => r.issuerName)).toEqual(["Example Small Finance Bank", "ExampleBank"]);
  });

  it("answers the three GET reads from the fixtures, each with a fresh message_id", async () => {
    const { index, app, sides } = setup();
    const scheme = await ask(index, app, sides, "discovery_scheme_read", { schemeId: "SCH-EXFIN-PUBLIC-002" });
    expect(scheme.answer.body.message.scheme).toEqual(example("ReadSchemeNbfcResponse").message.scheme);
    expect(scheme.answer.body.context.message_id).not.toBe(scheme.request.body.context.message_id);
    const card = await ask(index, app, sides, "discovery_ratecard_read", { rateCardId: "RC-EXBANK-2026-W38" });
    expect(card.answer.body.message.rateCard.buckets).toHaveLength(2);
    const profile = await ask(index, app, sides, "discovery_capability_read", { subscriberId: "fd.examplebank.in" });
    expect(profile.answer.body.message.participant).toMatchObject({ subscriberId: "fd.examplebank.in", role: "DEPOSIT_ISSUER" });
    for (const x of [scheme, card, profile]) expect([...x.seen.findings, ...x.judged.findings]).toEqual([]);
  });

  it("refuses an unknown scheme with a NACK, HTTP 200", async () => {
    const { index, app, sides } = setup();
    const x = await ask(index, app, sides, "discovery_scheme_read", { schemeId: "SCH-NONE" });
    expect(x.seen.findings).toEqual([expect.objectContaining({ rule: "journey.object-unknown", errorCode: "FD-PWB-0005" })]);
    expect(x.answer.httpStatus).toBe(200);
    expect(x.answer.body).toMatchObject({ message: { ack: { status: "NACK" } }, error: { code: "FD-PWB-0005" } });
    expect(schemaErrors("discovery_scheme_read", "response", x.answer.body)).toEqual([]);
  });

  it("does not take a booking request", async () => {
    const { index, app, sides } = setup();
    const request = await app.draft(sides.app, { action: "quote_request" });
    const seen = await index.observe(sides.index, { body: request.body, action: "quote_request" });
    expect(seen.findings.map((f) => f.rule)).toEqual(["direction.sender"]);
    await expect(index.draft(seen.state, { action: "quote_request", answering: { body: request.body, action: "quote_request" } })).rejects.toThrow(/answers only the discovery reads/);
  });
});
