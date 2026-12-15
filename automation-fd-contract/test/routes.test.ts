import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  canonicalJson,
  computeTableHash,
  deriveRouteTable,
  loadRouteTable,
  RouteTableError,
  routeTableProblems,
  type FdRoute,
  type FdRouteTable,
} from "../src/index.js";
import { ROUTES, SPEC, TABLE } from "./helpers.js";

/** The test vector shared by every implementation (FD-ROUTE-TABLE.md, "tableHash"). */
const VECTOR = {
  routes: [
    {
      action: "deposit_events_read",
      kind: "request",
      method: "GET",
      path: "/deposits/{depositId}/events",
      pathParams: ["depositId"],
      mode: "SYNC",
      caller: "INVESTOR_APP",
      callee: "DEPOSIT_ISSUER",
      callback: null,
      inReplyTo: null,
      hasBody: false,
      versionGuard: null,
      sla: "P95 ≤ 2s",
      requirements: ["FD-LCY-01"],
      operationId: "readDepositEvents",
    },
  ],
  canonical:
    '[{"action":"deposit_events_read","callback":null,"callee":"DEPOSIT_ISSUER","caller":"INVESTOR_APP","hasBody":false,"inReplyTo":null,"kind":"request","method":"GET","mode":"SYNC","operationId":"readDepositEvents","path":"/deposits/{depositId}/events","pathParams":["depositId"],"requirements":["FD-LCY-01"],"sla":"P95 ≤ 2s","versionGuard":null}]',
  tableHash: "9584937ce11f12d3bb38a9e7d30ac81d29918aec87b87bce5f8488b7241484d7",
};

function table(routes: FdRoute[], overrides: Partial<FdRouteTable> = {}): FdRouteTable {
  return { formatVersion: 1, domain: "ONDC:FIS14:FD", version: "0.1.4", tableHash: computeTableHash(routes), routes, ...overrides };
}

describe("tableHash", () => {
  it("canonicalises exactly as FD-ROUTE-TABLE.md's test vector", () => {
    expect(canonicalJson(VECTOR.routes)).toBe(VECTOR.canonical);
  });
  it("hashes the test vector to the published tableHash", () => {
    expect(computeTableHash(VECTOR.routes)).toBe(VECTOR.tableHash);
  });
  it("loads the test vector as a one-route table", () => {
    const index = loadRouteTable(table(VECTOR.routes as FdRoute[]));
    expect(index.table.tableHash).toBe(VECTOR.tableHash);
    expect(index.get("deposit_events_read").path).toBe("/deposits/{depositId}/events");
  });
});

describe("deriveRouteTable (from the spec, by FD-ROUTE-TABLE.md's rules)", () => {
  const routes = TABLE.routes;
  const count = (f: (r: FdRoute) => boolean) => routes.filter(f).length;

  it("has 35 requests (13 GET, 22 POST), 15 callbacks and 10 webhooks", () => {
    expect(routes).toHaveLength(60);
    expect(count((r) => r.kind === "request")).toBe(35);
    expect(count((r) => r.kind === "request" && r.method === "GET")).toBe(13);
    expect(count((r) => r.kind === "request" && r.method === "POST")).toBe(22);
    expect(count((r) => r.kind === "callback")).toBe(15);
    expect(count((r) => r.kind === "webhook")).toBe(10);
  });

  it("names the domain and the numeric release", () => {
    expect(TABLE.domain).toBe("ONDC:FIS14:FD");
    expect(TABLE.version).toBe("0.1.4");
    expect(TABLE.formatVersion).toBe(1);
  });

  it("drops the N-01/N-02 prefixes from caller and callee", () => {
    for (const r of routes) {
      expect(["INVESTOR_APP", "DEPOSIT_ISSUER", "INDEX"]).toContain(r.caller);
      expect(["INVESTOR_APP", "DEPOSIT_ISSUER", "INDEX"]).toContain(r.callee);
    }
    expect(count((r) => r.callee === "INDEX")).toBe(4);
  });

  it("addresses callbacks at /<callback action> and webhooks at /<name>", () => {
    for (const r of routes.filter((x) => x.kind !== "request")) {
      expect(r.method).toBe("POST");
      expect(r.path).toBe(`/${r.action}`);
    }
    // servicing_request_create's callback is on_servicing_request, not on_servicing_request_create.
    expect(ROUTES.get("servicing_request_create").callback).toBe("on_servicing_request");
    expect(ROUTES.get("on_servicing_request").inReplyTo).toBe("servicing_request_create");
  });

  it("pairs every asynchronous request with its callback, both ways", () => {
    for (const r of routes.filter((x) => x.kind === "request" && x.mode === "ASYNC_ACK_CALLBACK")) {
      const cb = ROUTES.get(r.callback as string);
      expect(cb.kind).toBe("callback");
      expect(cb.inReplyTo).toBe(r.action);
      expect(cb.caller).toBe(r.callee);
    }
    expect(count((r) => r.kind === "request" && r.mode === "ASYNC_ACK_CALLBACK")).toBe(15);
  });

  it("marks the 10 version-guarded booking actions", () => {
    expect(routes.filter((r) => r.versionGuard === "application").map((r) => r.action).sort()).toEqual([
      "account_link",
      "application_cancel",
      "application_confirm",
      "eligibility_check",
      "kyc_assertion_submit",
      "kyc_initiate",
      "nominee_register",
      "party_submit",
      "payment_instruct",
      "payment_report",
    ]);
  });

  it("has bodiless GETs only", () => {
    for (const r of routes) expect(r.hasBody).toBe(r.method !== "GET");
  });

  it("is sorted by action and its tableHash is the hash of its routes", () => {
    const actions = routes.map((r) => r.action);
    expect(actions).toEqual([...actions].sort());
    expect(TABLE.tableHash).toBe(computeTableHash(routes));
    expect(routeTableProblems(TABLE)).toEqual([]);
  });

  it("is reproducible", () => {
    expect(deriveRouteTable(SPEC)).toEqual(TABLE);
  });

  // The same hash @ondc/build-tools' deriveFdRoutes gives over the paths fd-protocol's
  // spec/to_pwb.py flattens from this spec (cross-checked when this library was written).
  it.skipIf(process.env.FD_SPEC !== undefined)("hashes the vendored spec's table as build-tools does", () => {
    expect(TABLE.tableHash).toBe("98fafece696ffaa5125e372f67e4bc19ef82aa6e868cf5c93a1d5362d8c32141");
  });
});

describe("loadRouteTable", () => {
  it("accepts a build.yaml object, the table, and either as YAML text", () => {
    const build = { info: { domain: "ONDC:FIS14:FD" }, "x-fd-routes": TABLE };
    for (const input of [build, TABLE, stringify(build), JSON.stringify(TABLE)]) {
      expect(loadRouteTable(input).table).toEqual(TABLE);
    }
  });

  it("fails closed on a tableHash that does not match", () => {
    const bad = { ...TABLE, tableHash: "0".repeat(64) };
    expect(() => loadRouteTable(bad)).toThrow(RouteTableError);
    expect(() => loadRouteTable(bad)).toThrow(/does not match the routes/);
  });

  it("fails closed on a route edited without re-hashing", () => {
    const routes = structuredClone(TABLE.routes);
    (routes[0] as FdRoute).sla = "edited";
    expect(() => loadRouteTable({ ...TABLE, routes })).toThrow(/does not match/);
  });

  it("rejects a duplicate action, an ambiguous template and a wrong format version", () => {
    const one = ROUTES.get("deposit_read");
    const dup = [one, { ...one }];
    expect(() => loadRouteTable(table(dup))).toThrow(/declared twice/);
    const ambiguous = [one, { ...one, action: "deposit_read_two", path: "/deposits/{id}", pathParams: ["id"], operationId: "x" }];
    expect(() => loadRouteTable(table(ambiguous))).toThrow(/ambiguous/);
    expect(() => loadRouteTable(table([one], { formatVersion: 2 as 1 }))).toThrow(/formatVersion/);
  });

  it("rejects a table that breaks one direction per action", () => {
    const route = { ...ROUTES.get("deposit_read"), caller: "DEPOSIT_ISSUER" as const };
    expect(() => loadRouteTable(table([route]))).toThrow(/sent by INVESTOR_APP/);
  });

  it("rejects a callback whose request does not name it", () => {
    const request = { ...ROUTES.get("party_submit"), callback: "on_something_else" };
    const callback = ROUTES.get("on_party_submit");
    expect(() => loadRouteTable(table([callback, request]))).toThrow(/names callback on_something_else/);
  });

  it("rejects unsorted routes", () => {
    const a = ROUTES.get("deposit_read");
    const b = ROUTES.get("application_read");
    expect(() => loadRouteTable(table([a, b]))).toThrow(/not sorted/);
  });

  it("lists every problem at once", () => {
    try {
      loadRouteTable({ formatVersion: 9, domain: "", version: "0.1.4-draft", tableHash: "x", routes: [] });
      expect.unreachable();
    } catch (e) {
      expect((e as RouteTableError).problems.length).toBeGreaterThanOrEqual(4);
    }
  });
});

describe("match", () => {
  const m = (method: string, path: string) => ROUTES.match(method, path);

  it("prefers a literal segment to a {param}", () => {
    expect(m("POST", "/deposits/query")?.route.action).toBe("portfolio_query");
    expect(m("GET", "/deposits/FD-1")?.route.action).toBe("deposit_read");
    expect(m("GET", "/deposits/query")?.route.action).toBe("deposit_read");
  });

  it("tells the same template apart by method", () => {
    expect(m("GET", "/applications/APP-1/payment-instruction")?.route.action).toBe("payment_read");
    expect(m("POST", "/applications/APP-1/payment-instruction")?.route.action).toBe("payment_instruct");
    expect(m("post", "/applications/APP-1/payment-instruction/report")?.route.action).toBe("payment_report");
  });

  it("percent-decodes parameters and ignores the query string", () => {
    const match = m("GET", "/deposits/FD%2FEXBANK%20001/events?since=2027-01-01");
    expect(match?.route.action).toBe("deposit_events_read");
    expect(match?.params).toEqual({ depositId: "FD/EXBANK 001" });
  });

  it("matches callbacks and webhooks by their own path", () => {
    expect(m("POST", "/on_servicing_request")?.route.action).toBe("on_servicing_request");
    expect(m("POST", "/sla_escalation")?.route.action).toBe("sla_escalation");
  });

  it("matches nothing for an empty segment, a wrong method or an unknown path", () => {
    expect(m("GET", "/deposits/")).toBeUndefined();
    expect(m("DELETE", "/deposits/FD-1")).toBeUndefined();
    expect(m("POST", "/deposits/FD-1/unknown")).toBeUndefined();
    expect(m("GET", "deposits/FD-1")).toBeUndefined();
  });

  it("matches every route's own template", () => {
    for (const route of ROUTES.routes) {
      const concrete = route.path.replace(/\{([^}]+)\}/g, "X-$1");
      const match = ROUTES.match(route.method, concrete);
      expect(match?.route.action, `${route.method} ${concrete}`).toBe(route.action);
      for (const p of route.pathParams) expect(match?.params[p]).toBe(`X-${p}`);
    }
  });
});
