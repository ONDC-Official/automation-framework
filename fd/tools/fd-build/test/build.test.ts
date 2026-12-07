/**
 * FD's build tool: fd/spec builds into a build with every flow, role tags and directives where the
 * build format keeps them; each way a flow can be wrong is refused, with the file and step named.
 */
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { parse, stringify } from "yaml";
import { loadRouteTable } from "@ondc-fd/fd-routes";
import { loadTemplates } from "@ondc-fd/fd-templates";
import { BuildError, buildFd, FLOW_GROUPS } from "../src/build.ts";

const SPEC = resolve(import.meta.dirname, "../../../spec");
const routes = loadRouteTable().routes;
const templates = loadTemplates();
type Obj = Record<string, any>;

/** A copy of fd/spec with `flowId`'s file changed by `edit`. */
function broken(flowId: string, edit: (f: Obj) => void): string {
  const dir = mkdtempSync(join(tmpdir(), "fd-build-"));
  cpSync(SPEC, dir, { recursive: true });
  const file = join(dir, "flows/FIXED DEPOSIT", `${flowId}.yaml`);
  const f = parse(readFileSync(file, "utf8")) as Obj;
  edit(f);
  writeFileSync(file, stringify(f));
  return dir;
}
const refuses = (dir: string, pattern: RegExp) => assert.throws(() => buildFd(dir, routes, templates), (e) => e instanceof BuildError && e.problems.some((p) => pattern.test(p)));

describe("FD build", () => {
  const { build, flows } = buildFd(SPEC, routes, templates);
  const flow = (id: string) => (build["x-flows"] as Obj[]).find((f) => f.id === id)!;

  it("builds all 13 flows, every action of the spec as a path, the docs and changelogs", () => {
    assert.equal(flows, 13);
    const actions = Object.values(build["paths"] as Obj).flatMap((item: Obj) => ["get", "post"].map((m) => item[m]?.["x-fd-action"]).filter(Boolean));
    assert.deepEqual(new Set(actions), new Set(routes.map((r) => r.action)));
    assert.ok(Object.keys(build["x-docs"] as Obj).some((k) => k.startsWith("changelog/")));
  });
  it("steps get action ids, owners by sender and callbacks their request", () => {
    const steps = flow("fd_stale_version").config.steps as Obj[];
    assert.deepEqual(steps.filter((s) => s.api === "application_confirm").map((s) => s.action_id), ["application_confirm_1", "application_confirm_2"]);
    const cb = steps.find((s) => s.action_id === "on_application_confirm_2")!;
    assert.deepEqual([cb.owner, cb.responseFor], ["BPP", "application_confirm_2"]);
  });
  it("a flow's roles become its tags; a directive rides in defaultPayload.fdScenario beside the spec's example", () => {
    assert.ok(flow("fd_stale_version").tags.includes("ISSUER-UNDER-TEST") && !flow("fd_stale_version").tags.includes("INVESTOR-UNDER-TEST"));
    const step = (flow("fd_stale_version").config.steps as Obj[]).find((s) => s.action_id === "application_confirm_1")!;
    assert.deepEqual(step.mock.defaultPayload.fdScenario, { staleVersion: true });
    assert.ok(step.mock.defaultPayload.message, "a body for the step: the spec's worked example, else the action's template");
    const everyStep = (build["x-flows"] as Obj[]).flatMap((f) => f.config.steps as Obj[]);
    const post = new Set(routes.filter((r) => r.method === "POST").map((r) => r.action));
    assert.deepEqual(everyStep.filter((s) => post.has(s.api) && !s.mock.defaultPayload.message).map((s) => s.api), [], "every POST step has a body (GETs have none)");
  });
  it("describes the protocol for the website: every action's fields, the journeys' action graph, the L1 rules", () => {
    const attrs = build["x-attributes"] as Obj[];
    assert.equal(attrs.length, 1);
    assert.equal(attrs[0]!.meta.use_case_id, "FIXED DEPOSIT");
    const set = attrs[0]!.attribute_set as Obj;
    assert.equal(Object.keys(set).length, routes.length);
    assert.deepEqual(set["quote_request"].message.schemeId._description.required, true);
    assert.equal(set["quote_request"].context._description.owner, "BAP");
    assert.ok(set["deposit_read"].message, "a GET read is described by its answer");
    const sa = build["x-supported-actions"] as Obj;
    for (const r of routes.filter((x) => x.callback)) {
      assert.ok(sa.supportedActions[r.action].includes(r.callback), `${r.action} → ${r.callback}`);
      assert.deepEqual(sa.apiProperties[r.callback!], { async_predecessor: r.action, transaction_partner: [r.action] });
    }
    assert.deepEqual(sa.supportedActions["null"], ["consent_grant"]);
    const tests = (build["x-validations"] as Obj)._TESTS_ as Obj;
    assert.equal(Object.keys(tests).length, routes.length);
    assert.equal(tests["application_confirm"][0]._NAME_, "APPLICATION_CONFIRM_CONTEXT");
  });

  it("refuses an action the spec does not have", () => refuses(broken("fd_booking", (f) => f.steps.push({ api: "loan_apply", description: "x" })), /fd_booking\.yaml: step 23 \(loan_apply\): loan_apply is not an FD action/));
  it("refuses a callback before its request", () => refuses(broken("fd_booking", (f) => f.steps.unshift({ api: "on_application_create", description: "x" })), /the callback comes before any application_create step/));
  it("refuses an unknown directive, and one on the wrong kind of step", () => {
    refuses(broken("fd_booking", (f) => (f.steps[0].scenario = { shout: true })), /unknown directive shout/);
    refuses(broken("fd_booking", (f) => (f.steps[0].scenario = { deliveries: 5 })), /deliveries applies to a webhook/);
  });
  it("every flow carries exactly one group tag, kept in the build for the website's Flow Filters", () => {
    const groupOf = (f: Obj) => (f.tags as string[]).filter((t) => (FLOW_GROUPS as readonly string[]).includes(t));
    for (const f of build["x-flows"] as Obj[]) assert.equal(groupOf(f).length, 1, `${f.id}: ${groupOf(f).join(", ")}`);
    assert.deepEqual(groupOf(flow("fd_booking")), ["CORE"]);
    assert.deepEqual(groupOf(flow("fd_stale_version")), ["REFUSAL"]);
    refuses(broken("fd_booking", (f) => (f.meta.tags = ["WORKBENCH", "REPORTABLE"])), /fd_booking\.yaml: meta.tags names exactly one group/);
    refuses(broken("fd_booking", (f) => f.meta.tags.push("FAULT")), /it names CORE, FAULT/);
  });
  it("refuses a flow without a role, and a flow id that is not its file's", () => {
    refuses(broken("fd_booking", (f) => (f.meta.underTest = [])), /meta.underTest lists/);
    refuses(broken("fd_booking", (f) => (f.meta.flowId = "fd_other")), /meta.flowId fd_other is not the listed id fd_booking/);
  });
});
