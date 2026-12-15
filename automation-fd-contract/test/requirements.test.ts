import { describe, expect, it } from "vitest";
import { isRecord, requirementMapFromRoutes, requirementMapFromSpec, RequirementMapError, walkJson } from "../src/index.js";
import { ROUTES, SPEC, TABLE } from "./helpers.js";

const map = requirementMapFromSpec(SPEC);

describe("requirementMapFromSpec", () => {
  it("covers every action: requests, callbacks and webhooks", () => {
    expect(map.actions).toHaveLength(60);
    for (const route of TABLE.routes) expect(map.hasAction(route.action)).toBe(true);
  });

  it("maps an action to its x-fd-requirements", () => {
    expect(map.requirementsFor("application_confirm")).toEqual(["FD-PRD-10", "FD-PRD-11", "FD-PRD-12", "FD-IDN-02", "FD-IDN-06", "DP-13"]);
    expect(map.requirementsFor("sla_escalation")).toEqual(["FD-STA-02", "FD-SLA-01", "FD-OBS-01", "DP-7", "DP-14"]);
    expect(map.requirementsFor("on_deposit_booked")).toContain("FD-LIF-01");
  });

  it("gives a callback its request's IDs on request, since no callback declares its own", () => {
    for (const route of TABLE.routes.filter((r) => r.kind === "callback")) {
      expect(map.requirementsFor(route.action)).toEqual([]);
      expect(map.requestOf(route.action)).toBe(route.inReplyTo);
      expect(map.requirementsFor(route.action, { inheritFromRequest: true })).toEqual(map.requirementsFor(route.inReplyTo as string));
    }
  });

  it("looks up the actions behind a requirement", () => {
    expect(map.actionsFor("FD-IDN-06").sort()).toEqual(
      TABLE.routes.filter((r) => r.versionGuard === "application").map((r) => r.action).sort(),
    );
    expect(map.actionsFor("FD-KYC-06").sort()).toEqual(["kyc_initiate", "kyc_status_read", "on_kyc_status"]);
    expect(map.actionsFor("NO-SUCH-ID")).toEqual([]);
  });

  it("is consistent both ways, and holds every ID the spec cites", () => {
    for (const action of map.actions) {
      for (const id of map.requirementsFor(action)) expect(map.actionsFor(id)).toContain(action);
    }
    const cited = new Set<string>();
    for (const [, node] of walkJson(SPEC.paths)) if (isRecord(node) && Array.isArray(node["x-fd-requirements"])) node["x-fd-requirements"].forEach((id) => cited.add(String(id)));
    for (const [, node] of walkJson(SPEC.webhooks)) if (isRecord(node) && Array.isArray(node["x-fd-requirements"])) node["x-fd-requirements"].forEach((id) => cited.add(String(id)));
    expect(new Set(map.requirementIds)).toEqual(cited);
  });

  it("throws for an unknown action", () => {
    expect(() => map.requirementsFor("quote.request")).toThrow(RequirementMapError);
  });
});

describe("requirementMapFromRoutes", () => {
  it("gives the same map as the spec, from the route table", () => {
    for (const source of [ROUTES, TABLE, TABLE.routes]) {
      const fromRoutes = requirementMapFromRoutes(source);
      expect([...fromRoutes.actions].sort()).toEqual([...map.actions].sort());
      for (const action of map.actions) {
        expect(fromRoutes.requirementsFor(action, { inheritFromRequest: true })).toEqual(map.requirementsFor(action, { inheritFromRequest: true }));
      }
    }
  });
});
