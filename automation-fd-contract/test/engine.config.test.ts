import { stringify } from "yaml";
import { describe, expect, it } from "vitest";
import {
  applyMutations,
  createEngine,
  deserialiseFdState,
  emptyFdState,
  emptyState,
  EngineError,
  fdStateProblems,
  loadRouteTable,
  parseJsonPath,
  ScenarioError,
  serialiseFdState,
  serialiseState,
  StateError,
} from "../src/index.js";
import { SPEC, SPEC_TEXT, TABLE } from "./helpers.js";
import { APP, BANK, keypair, Pair } from "./journey.js";

describe("createEngine", () => {
  it("takes the route table as build.yaml, the table, its YAML text, a loaded index, or derives it from the spec", () => {
    for (const routes of [{ "x-fd-routes": TABLE }, TABLE, stringify({ "x-fd-routes": TABLE }), loadRouteTable(TABLE), undefined]) {
      const engine = createEngine({ spec: SPEC_TEXT, routes, identity: APP, role: "INVESTOR_APP" });
      expect(engine.routes.table.tableHash).toBe(TABLE.tableHash);
    }
  });

  it("fails closed on a route table for another release, or a tampered one", () => {
    expect(() => createEngine({ spec: SPEC, routes: { ...TABLE, version: "0.1.3" }, identity: APP, role: "INVESTOR_APP" })).toThrow(/tableHash|release/);
    const tampered = structuredClone(TABLE);
    tampered.routes[0]!.sla = "changed";
    expect(() => createEngine({ spec: SPEC, routes: tampered, identity: APP, role: "INVESTOR_APP" })).toThrow(/tableHash/);
  });

  it("needs a signing key to play the issuer, and a known role", async () => {
    expect(() => createEngine({ spec: SPEC, identity: BANK, role: "DEPOSIT_ISSUER" })).toThrow(EngineError);
    const keys = await keypair();
    expect(createEngine({ spec: SPEC, identity: { ...BANK, signingPrivateKey: keys.seed, uniqueKeyId: "k" }, role: "DEPOSIT_ISSUER" }).role).toBe("DEPOSIT_ISSUER");
    expect(() => createEngine({ spec: SPEC, identity: APP, role: "KYC_PROVIDER" as never })).toThrow(/role/);
  });
});

describe("the session state", () => {
  it("is bound to the role the workbench played", async () => {
    const pair = await Pair.create();
    await expect(pair.app.engine.observe(pair.issuer.state, { body: {}, action: "quote_request" })).rejects.toThrow(/played DEPOSIT_ISSUER, not INVESTOR_APP/);
  });

  it("accepts v0's emptyState and adds the ledger; a null transaction id is minted on the first draft", async () => {
    const app = createEngine({ spec: SPEC, identity: APP, role: "INVESTOR_APP", counterparty: BANK });
    const draft = await app.draft(emptyState(), { action: "quote_request" });
    expect(draft.state.transactionId).toBe(draft.body.context.transaction_id);
    expect(draft.state.engine.role).toBe("INVESTOR_APP");
  });

  it("stores as canonical JSON and reads back unchanged; v0's serialiser takes it too", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("application_create");
    const text = serialiseFdState(pair.app.state);
    expect(text).toBe(serialiseState(pair.app.state));
    expect(deserialiseFdState(text)).toEqual(pair.app.state);
    expect(pair.app.engine.deserialise(pair.app.engine.serialise(pair.app.state))).toEqual(pair.app.state);
    expect(JSON.parse(text).engine.messages.length).toBeGreaterThan(0);
  });

  it("reads a stored v0 state with an empty ledger, and refuses anything else", () => {
    expect(deserialiseFdState(serialiseState(emptyState("t"))).engine.messages).toEqual([]);
    expect(() => deserialiseFdState("{}")).toThrow(StateError);
    const broken = JSON.parse(serialiseFdState(emptyFdState()));
    broken.engine.role = "NOBODY";
    expect(() => deserialiseFdState(JSON.stringify(broken))).toThrow(/engine.role/);
    expect(fdStateProblems({ ...emptyFdState(), engine: { ...emptyFdState().engine, messages: [{ seq: 5 }] } })).toContain("engine.messages[0] is not a message record in order");
  });

  it("keeps every finding observe reports", async () => {
    const pair = await Pair.create();
    await pair.bookUntil("eligibility_check");
    const x = await pair.request("party_submit", { scenario: { staleVersion: true } });
    expect(pair.issuer.state.engine.findings).toEqual(x.workbenchFindings);
  });

  it("needs the issuer under test to draft as investor app", async () => {
    const app = createEngine({ spec: SPEC, identity: APP, role: "INVESTOR_APP" });
    await expect(app.draft(app.initialState(), { action: "quote_request" })).rejects.toThrow(/issuer under test is not known/);
    const draft = await app.draft(app.initialState(), { action: "quote_request", counterparty: BANK });
    expect(draft.body.context).toMatchObject({ bpp_id: BANK.subscriberId, bpp_uri: BANK.subscriberUri });
    expect(draft.state.engine.counterparty).toEqual(BANK);
  });
});

describe("scenario.mutate", () => {
  const body = { context: { message_id: "m" }, message: { parties: [{ identifiers: [{ value: "A" }] }] } };

  it("parses the JSONPath subset", () => {
    expect(parseJsonPath("$.message.parties[0].identifiers[0]['value']")).toEqual(["message", "parties", 0, "identifiers", 0, "value"]);
    expect(parseJsonPath('message["a b"].c')).toEqual(["message", "a b", "c"]);
    expect(() => parseJsonPath("$")).toThrow(ScenarioError);
    expect(() => parseJsonPath("$..x")).toThrow(ScenarioError);
  });

  it("sets JSON values, raw strings and objects, creates what is missing, deletes with undefined, and never changes its input", () => {
    const out = applyMutations(body, [
      '$.message.parties[0].identifiers[0].value="B"',
      "$.message.version=3",
      "$.message.note=plain text",
      '$.message.extra.deep={"x":[1,2]}',
      "$.context.message_id=undefined",
      { path: "$.message.list[1]", value: true },
    ]);
    expect(out).toEqual({ context: {}, message: { parties: [{ identifiers: [{ value: "B" }] }], version: 3, note: "plain text", extra: { deep: { x: [1, 2] } }, list: [undefined, true] } });
    expect(body.message.parties[0]?.identifiers[0]?.value).toBe("A");
    expect(() => applyMutations(body, ["no-equals-sign"])).toThrow(/path=value/);
  });
});
