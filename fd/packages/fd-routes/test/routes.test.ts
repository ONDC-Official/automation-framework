import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { buildPath, canonicalJson, loadRouteTable, RouteMatcher, RouteTableError, ROUTES_PATH } from "../src/index.ts";

const SPEC_SHA = readFileSync(fileURLToPath(new URL("../../../spec/ondc-fd-protocol.yaml.sha256", import.meta.url)), "utf8").split(/\s+/)[0]!;
const table = loadRouteTable(ROUTES_PATH, SPEC_SHA);
const matcher = new RouteMatcher(table.routes);

describe("canonicalJson", () => {
  it("does not depend on key order", () => assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), canonicalJson({ a: [2, { c: 4, d: 3 }], b: 1 })));
  it("keeps array order", () => assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1])));
  it("refuses undefined and non-finite numbers", () => {
    assert.throws(() => canonicalJson({ a: undefined }));
    assert.throws(() => canonicalJson({ a: Number.NaN }));
  });
});

describe("the generated route table", () => {
  it("was generated from the pinned spec and its hash holds", () => {
    assert.equal(table.spec.sha256, SPEC_SHA);
    assert.equal(table.routes.length, 60);
  });

  it("is refused when tampered with", () => {
    const tampered = structuredClone(table);
    tampered.routes[0]!.path = "/quotes/x";
    const dir = mkdtempSync(join(tmpdir(), "fd-routes-"));
    writeFileSync(join(dir, "routes.json"), JSON.stringify(tampered));
    assert.throws(() => loadRouteTable(join(dir, "routes.json")), RouteTableError);
  });

  it("is refused for another spec", () => {
    assert.throws(() => loadRouteTable(ROUTES_PATH, "0".repeat(64)), RouteTableError);
  });

  // CHANGELOG-v0.1.4 F-5: "32 issuer, 24 investor-app and 4 index operations, 60 in all".
  it("splits 32 / 24 / 4 by receiver, as the protocol's changelog states", () => {
    const by = (r: string) => table.routes.filter((x) => x.receiver === r).length;
    assert.deepEqual([by("DEPOSIT_ISSUER"), by("INVESTOR_APP"), by("INDEX")], [32, 24, 4]);
  });

  it("has 35 operations, 15 callbacks, 10 webhooks; 20 SYNC, 15 ASYNC, 13 GET; 10 version-guarded", () => {
    const n = (f: (r: (typeof table.routes)[number]) => boolean) => table.routes.filter(f).length;
    assert.equal(n((r) => r.kind === "operation"), 35);
    assert.equal(n((r) => r.kind === "callback"), 15);
    assert.equal(n((r) => r.kind === "webhook"), 10);
    assert.equal(n((r) => r.mode === "SYNC"), 20);
    assert.equal(n((r) => r.kind === "operation" && r.mode === "ASYNC_ACK_CALLBACK"), 15);
    assert.equal(n((r) => r.method === "GET"), 13);
    assert.equal(n((r) => r.versionGuard), 10);
  });

  it("follows one direction per action: on_* issuer → investor app, every other action from the investor app", () => {
    for (const r of table.routes) {
      if (r.action.startsWith("on_")) assert.deepEqual([r.sender, r.receiver, r.base], ["DEPOSIT_ISSUER", "INVESTOR_APP", "bap_uri"], r.action);
      else assert.deepEqual([r.sender, r.base], ["INVESTOR_APP", "bpp_uri"], r.action);
    }
  });

  it("pairs every ASYNC operation with its callback both ways", () => {
    for (const r of table.routes.filter((x) => x.kind === "operation" && x.mode === "ASYNC_ACK_CALLBACK")) {
      const cb = table.routes.find((x) => x.action === r.callback);
      assert.ok(cb, r.action);
      assert.equal(cb!.answers, r.action);
      assert.equal(cb!.kind, "callback");
    }
  });

  it("addresses callbacks and webhooks at /<action>; sla_escalation is hosted by the issuer", () => {
    for (const r of table.routes.filter((x) => x.kind !== "operation")) assert.equal(r.path, `/${r.action}`);
    const sla = table.routes.find((r) => r.action === "sla_escalation")!;
    assert.deepEqual([sla.receiver, sla.base, sla.pathSource], ["DEPOSIT_ISSUER", "bpp_uri", "changelog"]);
  });
});

describe("RouteMatcher", () => {
  it("matches every route's own path, and only that route", () => {
    for (const r of table.routes) {
      const params = Object.fromEntries(r.pathParams.map((p) => [p, `X-${p}/1 ü`]));
      const path = buildPath(r.path, params);
      const hit = matcher.match(r.method, path, r.receiver);
      assert.equal(hit?.route.action, r.action, `${r.method} ${path}`);
      assert.deepEqual(hit!.params, params, "parameters decode back to their values");
      const others = table.routes.filter((o) => o !== r && o.method === r.method && o.receiver === r.receiver);
      for (const o of others) assert.notEqual(new RouteMatcher([o]).match(r.method, path, r.receiver)?.route.action, o.action);
    }
  });

  it("tells /deposits/query (POST) from /deposits/{depositId} (GET) by method", () => {
    assert.equal(matcher.match("POST", "/deposits/query", "DEPOSIT_ISSUER")?.route.action, "portfolio_query");
    assert.equal(matcher.match("GET", "/deposits/query", "DEPOSIT_ISSUER")?.route.action, "deposit_read");
  });

  it("answers payment_instruct and payment_read on one path by method", () => {
    assert.equal(matcher.match("POST", "/applications/A1/payment-instruction", "DEPOSIT_ISSUER")?.route.action, "payment_instruct");
    assert.equal(matcher.match("GET", "/applications/A1/payment-instruction", "DEPOSIT_ISSUER")?.route.action, "payment_read");
  });

  it("does not match unknown paths, wrong methods, empty parameters or another receiver's paths", () => {
    assert.equal(matcher.match("POST", "/quotes/extra", "DEPOSIT_ISSUER"), undefined);
    assert.equal(matcher.match("DELETE", "/quotes", "DEPOSIT_ISSUER"), undefined);
    assert.equal(matcher.match("GET", "/applications/", "DEPOSIT_ISSUER"), undefined);
    assert.equal(matcher.match("POST", "/on_application_create", "DEPOSIT_ISSUER"), undefined);
    assert.equal(matcher.match("POST", "/on_application_create", "INVESTOR_APP")?.route.action, "on_application_create");
    assert.equal(matcher.match("POST", "/quotes", "INDEX"), undefined);
  });

  it("refuses to build a path with a missing parameter", () => {
    assert.throws(() => buildPath("/applications/{applicationId}", {}));
  });
});
