/**
 * Jest runs each test file in its own `vm` realm, where `structuredClone` returns objects whose
 * prototype is the outer realm's `Object.prototype`. The mock playground's tests run under Jest, so
 * plain JSON from another realm must count as plain JSON. (Found by running the CommonJS build
 * under the playground's Jest: every `sent` failed with "a message body must be plain JSON".)
 */
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { canonicalize, emptyFdState, isJsonValue, isPlainObject, serialiseFdState } from "../src/index.js";

describe("values from another realm", () => {
  const foreign = runInNewContext('({ a: 1, b: [1, { c: "x" }], n: null })') as Record<string, unknown>;

  it("are plain objects and plain JSON", () => {
    expect(Object.getPrototypeOf(foreign)).not.toBe(Object.prototype);
    expect(isPlainObject(foreign)).toBe(true);
    expect(isJsonValue(foreign)).toBe(true);
  });

  it("are still told apart from dates, maps and class instances", () => {
    expect(isJsonValue(runInNewContext("new Date(0)"))).toBe(false);
    expect(isJsonValue(runInNewContext("new Map()"))).toBe(false);
    expect(isJsonValue(runInNewContext("new (class A { constructor() { this.x = 1 } })()"))).toBe(false);
    expect(isJsonValue(Object.create(null))).toBe(true);
  });

  it("serialise inside a state, and canonicalise, boxed primitives included", () => {
    const state = { ...emptyFdState("t"), engine: { ...emptyFdState("t").engine, consents: { c: foreign } } };
    expect(() => serialiseFdState(state as never)).not.toThrow();
    expect(canonicalize(runInNewContext("[new Number(3), new String('s'), new Boolean(false)]"))).toBe('[3,"s",false]');
  });
});
