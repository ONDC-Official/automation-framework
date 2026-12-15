import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ACTION_GROUPS,
  BOOKING_FLOW_ACTIONS,
  BOOKING_FLOW_ID,
  CERTIFICATION_ROLES,
  CertificationError,
  SCENARIO_COVERAGE,
  SCENARIO_GROUPS,
  SCENARIOS,
  SPEC_DEPENDENCIES,
  WORKBENCH_SCENARIO_GROUP,
  WORKBENCH_SCENARIOS,
  actionOf,
  isRecord,
  loadScenarioCatalogue,
  requirementMapFromSpec,
  routeSlas,
  SCENARIO_FLOW_IDS,
  scenarioFlowId,
  scenarioRequirementIds,
  specOperations,
  type CertificationRole,
  type SpecDocument,
} from "../src/index.js";
import { ROUTES, SPEC, SPEC_TEXT, TABLE } from "./helpers.js";

const catalogue = loadScenarioCatalogue(SPEC);
const map = requirementMapFromSpec(SPEC);

/** testing.md's sections, by scenario number. */
const SECTIONS: [number, number, string][] = [
  [1, 5, "Happy paths"],
  [6, 16, "The paths that actually break"],
  [17, 20, "Adversarial"],
  [21, 25, "Nomination"],
  [26, 33, "Withdrawal"],
  [34, 38, "State and consistency"],
  [39, 46, "Servicing outcomes and nomination rules"],
  [47, 50, "ONDC context"],
  [51, 55, "ONDC addressing and acknowledgement"],
  [56, 58, "One direction per action"],
  [59, 60, "Indicative reads and message size"],
];

/** Independently of the catalogue: the action group of every action (a callback has its request's). */
function groupsBySpec(): Map<string, string> {
  const out = new Map<string, string>();
  for (const op of specOperations(SPEC)) {
    const action = actionOf(op);
    const group = op.op["x-fd-action-group"] ?? op.parent?.op["x-fd-action-group"];
    if (action && typeof group === "string") out.set(action, group);
  }
  return out;
}

/** Independently of the catalogue: the requirement IDs of every route `role` takes part in within `groups`. */
function inScopeBySpec(role: CertificationRole, groups: string[]): string[] {
  const groupOf = groupsBySpec();
  const ids = new Set<string>();
  for (const route of TABLE.routes) {
    if (route.caller !== role && route.callee !== role) continue;
    if (!groups.includes(groupOf.get(route.action) ?? "")) continue;
    for (const id of map.requirementsFor(route.action, { inheritFromRequest: true })) ids.add(id);
  }
  return [...ids].sort();
}

/** The operations the booking-only gaps of 0.1.4 came from, before scenarios 8, 11, 101 and 102 ran. */
const GAP_ACTIONS = ["consent_withdraw", "application_cancel", "on_action_required", "on_application_state_change", "on_refund_status"];
const FORMER_BOOKING_GAPS = ["FD-CON-05", "FD-CON-07", "FD-ERR-01", "FD-ERR-04", "FD-ERR-05", "FD-JRN-04", "FD-REF-01", "FD-REF-02", "FD-REF-03", "FD-STA-01", "FD-STA-02"];
/** The flows that closed them. */
const GAP_FLOWS = ["fd_document_rejected", "fd_vkyc_window_lapsed", "fd_cancelled_after_funding", "fd_consent_withdrawn"];
const ALL = [...SCENARIOS, ...WORKBENCH_SCENARIOS];

describe("SCENARIOS", () => {
  it("holds testing.md's 60 scenarios, numbered 1 to 60, in its sections", () => {
    expect(SCENARIOS.map((s) => s.n)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    for (const [from, to, group] of SECTIONS) {
      for (let n = from; n <= to; n++) expect(SCENARIOS[n - 1]?.group, `scenario ${n}`).toBe(group);
    }
    expect([...new Set(SCENARIOS.map((s) => s.group))]).toEqual([...SCENARIO_GROUPS]);
  });

  const testingMd = process.env.FD_TESTING_MD ?? resolve(dirname(fileURLToPath(import.meta.url)), "../../fd-protocol/docs-site/docs/getting-started/testing.md");
  it.skipIf(!existsSync(testingMd))("agrees with testing.md: 60 numbered scenarios under the same headings", () => {
    const text = readFileSync(testingMd, "utf8");
    const body = text.slice(text.indexOf("## Scenarios worth building"), text.indexOf("## The idempotency test"));
    const numbers = [...body.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
    expect(numbers).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    const headings = [...body.matchAll(/^### (.+)$/gm)].map((m) => m[1]?.trim());
    expect(headings).toEqual([...SCENARIO_GROUPS]);
  });

  it("gives every scenario a title, roles and a known coverage", () => {
    for (const s of SCENARIOS) {
      expect(s.title.length, `scenario ${s.n}`).toBeGreaterThan(10);
      expect(s.roles.length, `scenario ${s.n}`).toBeGreaterThan(0);
      for (const role of s.roles) expect(CERTIFICATION_ROLES).toContain(role);
      expect(new Set(s.roles).size).toBe(s.roles.length);
      expect(SCENARIO_COVERAGE).toContain(s.coverage);
    }
  });

  it("keeps flows on flow scenarios: fd_booking or the scenario's own flow, as to_pwb.py names it", () => {
    for (const s of SCENARIOS) {
      if (s.coverage === "flow") {
        expect(s.flows.length, `scenario ${s.n}`).toBeGreaterThan(0);
        for (const f of s.flows) expect([BOOKING_FLOW_ID, SCENARIO_FLOW_IDS[s.n]], `scenario ${s.n}`).toContain(f);
      } else {
        expect(s.flows, `scenario ${s.n}`).toEqual([]);
      }
    }
    expect(scenarioFlowId(6)).toBe("fd_quote_expired");
    expect(scenarioFlowId(34)).toBe("fd_stale_version");
    expect(scenarioFlowId(101)).toBe("fd_cancelled_after_funding");
    expect(() => scenarioFlowId(0)).toThrow(RangeError);
    expect(() => scenarioFlowId(2)).toThrow(/has no flow of its own/);
    // Every mapped scenario is a flow scenario using its flow, and no two share one.
    for (const [n, id] of Object.entries(SCENARIO_FLOW_IDS)) expect(catalogue.scenario(Number(n))).toMatchObject({ coverage: "flow", flows: [id] });
    expect(new Set(Object.values(SCENARIO_FLOW_IDS)).size).toBe(Object.keys(SCENARIO_FLOW_IDS).length);
  });

  it("covers the booking flow, the M6 flows (6, 12, 34–38) and 8 and 11 by flow", () => {
    const byFlow = SCENARIOS.filter((s) => s.coverage === "flow");
    expect(byFlow.map((s) => s.n)).toEqual([1, 6, 8, 9, 11, 12, 34, 35, 36, 37, 38]);
    expect(SCENARIOS[0]?.flows).toEqual([BOOKING_FLOW_ID]);
    for (const n of [6, 8, 11, 12, 34, 35, 36, 37, 38]) expect(SCENARIOS[n - 1]?.flows).toEqual([SCENARIO_FLOW_IDS[n]]);
    // 8 and 11 judge the investor app: the workbench, as issuer, raises the action and lets the VKYC window lapse.
    for (const n of [8, 11]) expect(SCENARIOS[n - 1]?.roles).toEqual(["INVESTOR_APP"]);
    // 34's flow sends the stale confirm itself, so it judges only the issuer.
    expect(SCENARIOS[33]?.roles).toEqual(["DEPOSIT_ISSUER"]);
    // 9: the workbench never returns a browser redirect, so the booking flow is the scenario for an app.
    expect(SCENARIOS[8]).toMatchObject({ flows: [BOOKING_FLOW_ID], roles: ["INVESTOR_APP"] });
  });

  it("names its spec dependencies on, and only on, pending-spec scenarios", () => {
    for (const s of SCENARIOS) {
      if (s.coverage === "pending-spec") {
        expect(s.dependsOn?.length, `scenario ${s.n}`).toBeGreaterThan(0);
        for (const d of s.dependsOn ?? []) expect(Object.keys(SPEC_DEPENDENCIES)).toContain(d);
      } else {
        expect(s.dependsOn, `scenario ${s.n}`).toBeUndefined();
      }
    }
    expect(Object.keys(SPEC_DEPENDENCIES)).toEqual(["S3", "S7", "S8", "S9", "S10"]);
  });

  it("gives edge scenarios no actions and so no requirement IDs", () => {
    const edge = SCENARIOS.filter((s) => s.coverage === "edge");
    expect(edge.map((s) => s.n)).toEqual([17, 18, 46, 47, 48, 49, 50, 51, 53, 56]);
    for (const s of edge) expect([s.actions, s.requirementIds]).toEqual([[], []]);
  });

  it("names only actions that are in the spec", () => {
    for (const s of SCENARIOS) for (const a of s.actions) expect(map.hasAction(a), `scenario ${s.n}: ${a}`).toBe(true);
    for (const a of BOOKING_FLOW_ACTIONS) expect(map.hasAction(a), a).toBe(true);
  });

  it("cites only requirement IDs that exist in the spec's x-fd-requirements", () => {
    const known = new Set(map.requirementIds);
    for (const s of SCENARIOS) {
      for (const id of s.requirementIds) {
        expect(known.has(id), `scenario ${s.n}: ${id}`).toBe(true);
        expect(SPEC_TEXT.includes(id), id).toBe(true);
      }
    }
  });

  it("derives requirement IDs from the requirement map: the pinned ones equal a fresh derivation", () => {
    for (const s of ALL) {
      const derived = scenarioRequirementIds(map, s.actions);
      expect(s.requirementIds, `scenario ${s.n}: regenerate PINNED_REQUIREMENT_IDS`).toEqual(derived);
      expect(catalogue.scenario(s.n).requirementIds).toEqual(derived);
      expect(derived).toEqual([...derived].sort());
    }
    // A callback answers for its request's requirements.
    expect(scenarioRequirementIds(map, ["on_party_submit"])).toEqual(scenarioRequirementIds(map, ["party_submit"]));
    expect(() => scenarioRequirementIds(map, ["no_such_action"])).toThrow(CertificationError);
  });

  it("adds the workbench's own scenarios from 101: cancellation with a refund, consent withdrawal, SYNC answer times", () => {
    expect(WORKBENCH_SCENARIOS.map((s) => s.n)).toEqual([101, 102, 103]);
    for (const s of WORKBENCH_SCENARIOS) {
      const roles = s.n === 103 ? ["DEPOSIT_ISSUER"] : ["INVESTOR_APP", "DEPOSIT_ISSUER"];
      expect(s).toMatchObject({ group: WORKBENCH_SCENARIO_GROUP, coverage: "flow", flows: [scenarioFlowId(s.n)], roles });
      expect(s.requirementIds).toEqual(scenarioRequirementIds(map, s.actions));
      expect(catalogue.scenario(s.n)).toEqual(s);
    }
    expect(WORKBENCH_SCENARIOS[0]?.actions).toEqual(expect.arrayContaining(["application_cancel", "on_refund_status", "on_action_required", "on_application_state_change", "payment_read"]));
    expect(WORKBENCH_SCENARIOS[1]?.requirementIds).toEqual(["FD-CON-05", "FD-CON-07"]);
    expect(catalogue.scenarios.map((s) => s.n)).toEqual([...SCENARIOS.map((s) => s.n), 101, 102, 103]);
    // 103: the SYNC actions the issuer answers that declare an answer time, all of them.
    expect(WORKBENCH_SCENARIOS[2]?.actions).toEqual(["quote_request", "application_read", "kyc_status_read"]);
  });

  it("is frozen", () => {
    expect(Object.isFrozen(SCENARIOS)).toBe(true);
    expect(Object.isFrozen(SCENARIOS[0])).toBe(true);
    expect(Object.isFrozen(SCENARIOS[0]?.requirementIds)).toBe(true);
  });

  it("follows fd_booking's actions in scenario 1", () => {
    expect(SCENARIOS[0]?.actions).toEqual([...BOOKING_FLOW_ACTIONS]);
  });
});

describe("loadScenarioCatalogue", () => {
  it("reads the spec's action groups, and every operation has one", () => {
    expect(catalogue.actionGroups).toEqual([...ACTION_GROUPS]);
    for (const route of TABLE.routes) expect(catalogue.actionGroupOf(route.action), route.action).toBeDefined();
    expect(catalogue.actionGroupOf("on_application_confirm")).toBe("BOOKING");
    expect(catalogue.actionGroupOf("on_servicing_request")).toBe("SERVICING");
  });

  it("finds scenarios by requirement ID", () => {
    const ids = catalogue.scenariosFor("FD-IDN-06").map((s) => s.n);
    expect(ids).toContain(34);
    expect(ids).toContain(37);
    expect(catalogue.scenariosFor("NO-SUCH-ID")).toEqual([]);
    expect(() => catalogue.scenario(61)).toThrow(CertificationError);
  });

  it("fails closed on a spec that lacks an action the catalogue names", () => {
    const doc = structuredClone(SPEC) as SpecDocument;
    delete (doc.paths as Record<string, unknown>)["/quotes"];
    expect(() => loadScenarioCatalogue(doc)).toThrow(/quote_request is not in the spec/);
  });
});

describe("certificationPlan", () => {
  it("means booking only for an empty or absent declaration", () => {
    for (const role of CERTIFICATION_ROLES) {
      const absent = catalogue.certificationPlan(role);
      expect(absent.actionGroups).toEqual(["BOOKING"]);
      expect(catalogue.certificationPlan(role, {})).toEqual(absent);
      expect(catalogue.certificationPlan(role, { actionGroups: [] })).toEqual(absent);
      expect(catalogue.certificationPlan(role, { actionGroups: ["BOOKING"] })).toEqual(absent);
    }
  });

  it("puts in scope every requirement of the booking routes the role takes part in", () => {
    for (const role of CERTIFICATION_ROLES) {
      const plan = catalogue.certificationPlan(role);
      expect(plan.requirementIds).toEqual(inScopeBySpec(role, ["BOOKING"]));
      const groupOf = groupsBySpec();
      for (const a of plan.actions) expect(groupOf.get(a)).toBe("BOOKING");
    }
  });

  it("runs the booking flow, the role's M6 flows and the flows that close the booking gaps", () => {
    expect(catalogue.certificationPlan("DEPOSIT_ISSUER").flows).toEqual([
      "fd_answer_times",
      "fd_booking",
      "fd_cancelled_after_funding",
      "fd_consent_withdrawn",
      "fd_party_conflict",
      "fd_replaced_quote_digest",
      "fd_replayed_request",
      "fd_stale_version",
    ]);
    expect(catalogue.certificationPlan("DEPOSIT_ISSUER").runnable).toEqual([1, 34, 35, 36, 37, 101, 102, 103]);
    expect(catalogue.certificationPlan("INVESTOR_APP").flows).toEqual([
      "fd_booking",
      "fd_cancelled_after_funding",
      "fd_consent_withdrawn",
      "fd_document_rejected",
      "fd_out_of_order",
      "fd_quote_expired",
      "fd_redelivered_booking",
      "fd_vkyc_window_lapsed",
    ]);
    expect(catalogue.certificationPlan("INVESTOR_APP").runnable).toEqual([1, 6, 8, 9, 11, 12, 38, 101, 102]);
  });

  it("covers every booking requirement for either role, so a booking declaration is certifiable", () => {
    for (const role of CERTIFICATION_ROLES) {
      const plan = catalogue.certificationPlan(role);
      expect(plan.gaps, role).toEqual([]);
      expect(plan.covered).toEqual(plan.requirementIds);
      for (const id of FORMER_BOOKING_GAPS) expect(plan.covered, `${role} ${id}`).toContain(id);
      expect(plan.missingFlows).toEqual([]);
      expect(plan.declarationProblems).toEqual([]);
      expect(plan.blockers).toEqual([]);
      expect(plan.certifiable).toBe(true);
    }
  });

  it("reports honestly the requirements no runnable flow covers when the deployment lacks the flows that close them", () => {
    for (const role of CERTIFICATION_ROLES) {
      const all = catalogue.certificationPlan(role).flows;
      const plan = catalogue.certificationPlan(role, undefined, { availableFlows: all.filter((f) => !GAP_FLOWS.includes(f)) });
      const runnableIds = new Set(plan.runnable.flatMap((n) => catalogue.scenario(n).requirementIds));
      expect(plan.gaps).toEqual(plan.requirementIds.filter((id) => !runnableIds.has(id)));
      expect(plan.gaps).toEqual(FORMER_BOOKING_GAPS);
      expect([...plan.covered, ...plan.gaps].sort()).toEqual(plan.requirementIds);
      expect(plan.certifiable).toBe(false);
      expect(plan.blockers.some((b) => b.includes("no runnable flow covers"))).toBe(true);
      for (const gap of plan.gapDetails) {
        expect(gap.actions.length, gap.requirementId).toBeGreaterThan(0);
        for (const a of gap.actions) {
          expect(plan.actions).toContain(a);
          expect(map.requirementsFor(a, { inheritFromRequest: true })).toContain(gap.requirementId);
          expect(GAP_ACTIONS.some((g) => a === g || map.requestOf(a) === g)).toBe(true);
        }
        for (const n of gap.scenarios) expect(plan.runnable).not.toContain(n);
      }
    }
  });

  it("issues only when nothing in scope is uncovered", () => {
    // Drop the requirements of the operations no flow runs yet: what is left is all covered.
    const doc = structuredClone(SPEC) as SpecDocument;
    for (const op of specOperations(doc)) if (GAP_ACTIONS.includes(actionOf(op) ?? "")) delete op.op["x-fd-requirements"];
    for (const role of CERTIFICATION_ROLES) {
      const plan = loadScenarioCatalogue(doc).certificationPlan(role);
      expect(plan.gaps).toEqual([]);
      expect(plan.blockers).toEqual([]);
      expect(plan.certifiable).toBe(true);
    }
  });

  it("treats a flow the deployment lacks as not runnable", () => {
    const plan = catalogue.certificationPlan("DEPOSIT_ISSUER", undefined, { availableFlows: ["fd_booking", "fd_stale_version"] });
    expect(plan.flows).toEqual(["fd_booking", "fd_stale_version"]);
    expect(plan.missingFlows).toEqual(["fd_answer_times", "fd_cancelled_after_funding", "fd_consent_withdrawn", "fd_party_conflict", "fd_replaced_quote_digest", "fd_replayed_request"]);
    expect(plan.notRun).toContainEqual({ n: 35, coverage: "flow", missingFlows: ["fd_replayed_request"] });
    expect(plan.blockers.some((b) => b.includes("not available"))).toBe(true);
    const none = catalogue.certificationPlan("DEPOSIT_ISSUER", undefined, { availableFlows: [] });
    expect(none.flows).toEqual([]);
    expect(none.covered).toEqual([]);
    expect(none.gaps).toEqual(none.requirementIds);
    expect(none.blockers).toContain("no flow to run");
  });

  it("scopes scenarios by role", () => {
    const issuer = catalogue.certificationPlan("DEPOSIT_ISSUER");
    expect(issuer.scenarios).not.toContain(12); // the app's
    expect(issuer.outOfScope).toContainEqual({ n: 12, reason: "judges INVESTOR_APP, not DEPOSIT_ISSUER" });
    expect(catalogue.certificationPlan("INVESTOR_APP").scenarios).not.toContain(37);
    for (const plan of [issuer, catalogue.certificationPlan("INVESTOR_APP")]) {
      expect([...plan.scenarios, ...plan.outOfScope.map((o) => o.n)].sort((a, b) => a - b)).toEqual(ALL.map((s) => s.n));
    }
  });

  it("leaves out the action groups not declared, servicing actions included", () => {
    const booking = catalogue.certificationPlan("DEPOSIT_ISSUER");
    expect(booking.scenarios).not.toContain(26);
    expect(booking.requirementIds).not.toContain("FD-SRV-01");
    const servicing = catalogue.certificationPlan("DEPOSIT_ISSUER", {
      actionGroups: ["BOOKING", "SERVICING"],
      capabilities: { servicingActionsSupported: ["NOMINEE_UPDATE"] },
    });
    expect(servicing.requirementIds).toEqual(inScopeBySpec("DEPOSIT_ISSUER", ["BOOKING", "SERVICING"]));
    expect(servicing.requirementIds).toContain("FD-SRV-01");
    expect(servicing.scenarios).toEqual(expect.arrayContaining([25, 42, 45]));
    expect(servicing.outOfScope).toContainEqual({ n: 26, reason: "needs servicing action PARTIAL_WITHDRAWAL, which is not declared" });
    expect(servicing.outOfScope.map((o) => o.n)).toEqual(expect.arrayContaining([5, 26, 27, 44]));
    expect(servicing.declarationProblems).toEqual([]);
  });

  it("scopes the existing-customer check and licence-specific scenarios to the issuer's declaration", () => {
    expect(catalogue.certificationPlan("DEPOSIT_ISSUER").outOfScope).toContainEqual({ n: 2, reason: "needs etbCheckSupported, which is not declared" });
    expect(catalogue.certificationPlan("DEPOSIT_ISSUER", { capabilities: { etbCheckSupported: true } }).scenarios).toContain(2);
    expect(catalogue.certificationPlan("INVESTOR_APP").scenarios).toContain(2);

    const servicing = { actionGroups: ["BOOKING", "SERVICING"], capabilities: { servicingActionsSupported: ["PARTIAL_WITHDRAWAL"] } };
    expect(catalogue.certificationPlan("DEPOSIT_ISSUER", { ...servicing, regulatoryLicence: { licenceType: "NBFC_D" } }).scenarios).toEqual(expect.arrayContaining([30, 43]));
    expect(catalogue.certificationPlan("DEPOSIT_ISSUER", servicing).scenarios).toEqual(expect.arrayContaining([30, 43])); // undeclared: kept
    const bank = catalogue.certificationPlan("DEPOSIT_ISSUER", { ...servicing, regulatoryLicence: { licenceType: "SCB" } });
    expect(bank.outOfScope).toContainEqual({ n: 30, reason: "applies only to licence type NBFC_D, not SCB" });
  });

  it("adds discovery for an investor app only: the issuer takes part in no discovery operation", () => {
    const app = catalogue.certificationPlan("INVESTOR_APP", { actionGroups: ["DISCOVERY", "BOOKING"] });
    expect(app.actions).toContain("discovery_schemes_query");
    expect(app.requirementIds).toContain("FD-NFR-02");
    const issuer = catalogue.certificationPlan("DEPOSIT_ISSUER", { actionGroups: ["DISCOVERY", "BOOKING"] });
    expect(issuer.actions).not.toContain("discovery_schemes_query");
    const discoveryOnly = catalogue.certificationPlan("DEPOSIT_ISSUER", { actionGroups: ["DISCOVERY"] });
    expect(discoveryOnly.requirementIds).toEqual([]);
    expect(discoveryOnly.certifiable).toBe(false);
    expect(discoveryOnly.blockers[0]).toMatch(/nothing to certify/);
  });

  it("finds a declaration that contradicts itself", () => {
    const noTypes = catalogue.certificationPlan("DEPOSIT_ISSUER", { actionGroups: ["BOOKING", "SERVICING"] });
    expect(noTypes.declarationProblems).toEqual(["SERVICING is declared, but capabilities.servicingActionsSupported lists no servicing action"]);
    expect(noTypes.blockers).toContain(`declaration: ${noTypes.declarationProblems[0]}`);
    const noGroup = catalogue.certificationPlan("DEPOSIT_ISSUER", { capabilities: { servicingActionsSupported: ["NOMINEE_UPDATE"] } });
    expect(noGroup.declarationProblems).toEqual(["capabilities.servicingActionsSupported is declared without the SERVICING action group"]);
    const reserved = catalogue.certificationPlan("DEPOSIT_ISSUER", { actionGroups: ["SERVICING"], capabilities: { servicingActionsSupported: ["RE_KYC", "NOMINEE_UPDATE"] } });
    expect(reserved.declarationProblems).toEqual(["servicingActionsSupported declares reserved value(s) RE_KYC"]);
    const webhooks = catalogue.certificationPlan("INVESTOR_APP", { actionGroups: ["BOOKING"], capabilities: { webhooksSupported: ["on_deposit_booked", "on_kyc_status"] } });
    expect(webhooks.declarationProblems).toEqual([
      "webhooksSupported omits on_action_required, on_application_state_change, on_payment_status, on_refund_status, which its declared action groups oblige it to receive",
    ]);
    const complete = catalogue.certificationPlan("INVESTOR_APP", {
      capabilities: { webhooksSupported: ["on_action_required", "on_application_state_change", "on_deposit_booked", "on_kyc_status", "on_payment_status", "on_refund_status"] },
    });
    expect(complete.declarationProblems).toEqual([]);
  });

  it("refuses what it cannot read", () => {
    expect(() => catalogue.certificationPlan("NETWORK_ADMIN" as CertificationRole)).toThrow(CertificationError);
    expect(() => catalogue.certificationPlan("DEPOSIT_ISSUER", { actionGroups: ["BOOKINGS"] })).toThrow(/unknown action group/);
    expect(() => catalogue.certificationPlan("DEPOSIT_ISSUER", { actionGroups: ["SERVICING"], capabilities: { servicingActionsSupported: ["WITHDRAW"] } })).toThrow(/unknown servicing action/);
  });

  it("puts in every SYNC route with an answer-time SLA the issuer answers in a flow that runs it (103)", () => {
    const plan = catalogue.certificationPlan("DEPOSIT_ISSUER");
    const slas = routeSlas(ROUTES);
    const timed = plan.actions.filter((a) => {
      const r = ROUTES.get(a);
      return r.mode === "SYNC" && r.callee === "DEPOSIT_ISSUER" && (slas.get(a)?.clauses ?? []).some((c) => c.kind === "latency");
    });
    expect(timed.sort()).toEqual(["application_read", "kyc_status_read", "quote_request"]);
    expect(catalogue.scenario(103).actions.slice().sort()).toEqual(timed);
    expect(plan.flows).toContain("fd_answer_times");
    expect(catalogue.certificationPlan("INVESTOR_APP").scenarios).not.toContain(103);
  });

  it("lists edge scenarios apart, and never counts them as coverage", () => {
    const plan = catalogue.certificationPlan("DEPOSIT_ISSUER");
    expect(plan.edge).toEqual([17, 18, 46, 47, 48, 49, 50, 51, 53, 56]);
    for (const n of plan.edge) expect(plan.runnable).not.toContain(n);
    expect(catalogue.certificationPlan("INVESTOR_APP").edge).toEqual([17, 18, 46, 47, 48, 49, 50, 51]);
  });

  it("keeps an action with no action group in scope (fail closed)", () => {
    const doc = structuredClone(SPEC) as SpecDocument;
    const ops = specOperations(doc).filter((op) => actionOf(op) === "grievance_raise");
    for (const op of ops) delete op.op["x-fd-action-group"];
    const plan = loadScenarioCatalogue(doc).certificationPlan("DEPOSIT_ISSUER");
    expect(plan.actions).toContain("grievance_raise");
    expect(plan.actions).toContain("on_grievance_raise");
    expect(plan.gaps).toContain("FD-GRV-01");
  });

  it("reads action groups from the ActionGroup schema when x-fd-action-groups is absent", () => {
    const doc = structuredClone(SPEC) as SpecDocument;
    delete doc["x-fd-action-groups"];
    expect(loadScenarioCatalogue(doc).actionGroups).toEqual([...ACTION_GROUPS]);
    const schemas = (doc.components as Record<string, unknown>).schemas;
    if (isRecord(schemas)) delete schemas.ActionGroup;
    expect(() => loadScenarioCatalogue(doc)).toThrow(/no action groups/);
  });
});
