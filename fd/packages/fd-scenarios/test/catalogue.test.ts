import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { coverageCounts, loadCatalogue, playable } from "../src/index.ts";

describe("the scenario catalogue", () => {
  const list = loadCatalogue();

  it("holds all 60 certification scenarios, numbered 1 to 60, each with a coverage label and a note", () => {
    assert.deepEqual(list.map((s) => s.number), Array.from({ length: 60 }, (_, i) => i + 1));
    for (const s of list) assert.ok(s.note.length > 20, `scenario ${s.number} has no real note`);
  });

  it("labels automated or partial exactly the scenarios the runner can play", () => {
    const runnable = list.filter((s) => s.coverage === "automated" || s.coverage === "partial").map((s) => s.number);
    assert.deepEqual(runnable, playable());
  });

  it("never calls a scenario that needs the clock automated without saying so", () => {
    for (const s of list.filter((x) => x.needsClock)) assert.ok(s.coverage !== "needs-feature", `${s.number}`);
  });

  it("adds up to 60", () => {
    const c = coverageCounts(list);
    assert.equal(Object.values(c).reduce((a, b) => a + b, 0), 60);
  });
});

describe("what each playable scenario needs (the certification plan's input)", () => {
  it("every playable scenario has an entry, and nothing else does", async () => {
    const { playable } = await import("../src/runner.ts");
    const { SCENARIO_NEEDS } = await import("../src/catalogue.ts");
    assert.deepEqual(Object.keys(SCENARIO_NEEDS).map(Number).sort((a, b) => a - b), playable());
  });
  it("names only real action groups, and clock scenarios say so", async () => {
    const { SCENARIO_NEEDS, loadCatalogue } = await import("../src/catalogue.ts");
    const groups = new Set(["DISCOVERY", "BOOKING", "SERVICING", "DOCUMENTS", "GRIEVANCE"]);
    for (const [n, x] of Object.entries(SCENARIO_NEEDS)) for (const g of x.groups) assert.ok(groups.has(g), `${n}: ${g}`);
    for (const s of loadCatalogue().filter((c) => c.needsClock)) assert.equal(SCENARIO_NEEDS[s.number]?.ownIssuer, "clock", String(s.number));
  });
});
