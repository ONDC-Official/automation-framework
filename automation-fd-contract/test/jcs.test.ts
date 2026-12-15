import reference from "canonicalize";
import { describe, expect, it } from "vitest";
import { canonicalize, CanonicalizationError, walkJson } from "../src/index.js";
import { SPEC } from "./helpers.js";

// The vendored RFC 8785 implementation must agree with the `canonicalize` package (a dev
// dependency now, kept for this check) on every value it is given.
const VALUES: unknown[] = [
  null,
  true,
  false,
  0,
  -0,
  1,
  -1.5,
  1e21,
  1e-7,
  0.000001,
  123456789012345680000,
  4.5e-324,
  1.7976931348623157e308,
  "",
  "plain",
  "quote \" backslash \\ control \u0001 \u001f tab\tnewline\n",
  "₹ é € 😀    ",
  [],
  {},
  [1, "a", null, [true, { z: 1, a: 2 }]],
  { b: 1, a: [1.0, 1e21, 0.000001, -0], c: "₹ é", "€": true, é: 2 },
  { "€": 1, "\r": 2, "דּ": 3, "1": 4, "😀": 5, "\u0080": 6, "ö": 7 },
  { skip: undefined, fn: () => 1, keep: 1 },
  [undefined, () => 1, Symbol("s")],
  { nested: { deeper: { deepest: [{ y: 2, x: 1 }] } } },
  { toJSON: () => ({ b: 2, a: 1 }) },
  { when: new Date(Date.UTC(2026, 8, 17, 4, 48, 31, 180)) },
  // eslint-disable-next-line no-new-wrappers
  [new Number(3), new String("s"), new Boolean(false)],
];

describe("canonicalize (vendored RFC 8785)", () => {
  it.each(VALUES.map((v, i) => [i, v] as const))("agrees with the canonicalize package on value %i", (_, value) => {
    expect(canonicalize(value)).toBe(reference(value));
  });

  it("agrees with it on every object and array in the spec's components", () => {
    let count = 0;
    for (const [, node] of walkJson(SPEC.components)) {
      if (typeof node !== "object" || node === null) continue;
      expect(canonicalize(node)).toBe(reference(node));
      count++;
    }
    expect(count).toBeGreaterThan(1000);
  });

  it("returns undefined for a value with no JSON form", () => {
    expect(canonicalize(undefined)).toBeUndefined();
    expect(canonicalize(() => 1)).toBeUndefined();
  });

  it("refuses NaN, Infinity, lone surrogates, BigInt and cycles", () => {
    expect(() => canonicalize(Number.NaN)).toThrow(CanonicalizationError);
    expect(() => canonicalize({ a: Number.POSITIVE_INFINITY })).toThrow(/Infinity/);
    expect(() => canonicalize("\ud800")).toThrow(/surrogate/);
    expect(() => canonicalize({ "\udc00": 1 })).toThrow(/surrogate/);
    expect(() => canonicalize(1n)).toThrow(/BigInt/);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => canonicalize(cyclic)).toThrow(/Circular/);
  });

  it("allows the same object twice when it is not a cycle", () => {
    const shared = { a: 1 };
    expect(canonicalize([shared, shared])).toBe('[{"a":1},{"a":1}]');
  });
});
