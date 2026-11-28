import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TestClock } from "../src/index.ts";

describe("the test clock", () => {
  it("runs from an offset that only moves forward, and resets to real time", () => {
    let real = 1_000_000;
    const clock = new TestClock(() => real);
    assert.equal(clock.now().getTime(), 1_000_000);
    clock.advance(TestClock.durationMs("PT46M"));
    assert.equal(clock.now().getTime(), 1_000_000 + 46 * 60_000);
    real += 5_000;
    assert.equal(clock.now().getTime(), 1_005_000 + 46 * 60_000, "time still passes at real speed");
    assert.throws(() => clock.advance(-1), /only moves forward/);
    clock.reset();
    assert.equal(clock.offset, 0);
  });

  it("reads ISO 8601 durations of days, hours, minutes and seconds", () => {
    assert.equal(TestClock.durationMs("P2D"), 2 * 86_400_000);
    assert.equal(TestClock.durationMs("P1DT2H"), 26 * 3_600_000);
    assert.equal(TestClock.durationMs("PT1.5S"), 1_500);
    for (const bad of ["P", "PT", "P1M", "45M", "PT-1M"]) assert.throws(() => TestClock.durationMs(bad), bad);
  });
});
