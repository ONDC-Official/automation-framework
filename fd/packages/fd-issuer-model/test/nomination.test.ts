/**
 * The issuer's nomination checks (nomination.ts): the spec's own examples pass, and each code is
 * returned for its case, with the fieldPath the error catalogue asks for.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseDate } from "@ondc-fd/fd-calculations";
import type { JsonObject } from "@ondc-fd/fd-transport";
import { isMinorOn, nominationDate, nominationProblem } from "../src/nomination.ts";

const RECEIVED = parseDate("2026-12-07");
const capture = (method = "AADHAAR_E_AUTHENTICATION"): JsonObject => ({ capturedAt: "2026-09-17T10:24:01.000+05:30", capturedBy: "fd.exampledistributor.in", declarationTextVersion: "nomination-text-v1.0-en-IN", authenticationMethod: method, authenticationRef: "AUTH-1" });
/** The Workbench bank's declared nomination capability (its scheme's capabilities.nomination). */
const CAPS: JsonObject = { appointeeForMinorNominee: "OPTIONAL", authenticationMethodsAccepted: ["ELECTRONIC_SIGNATURE", "AADHAAR_E_AUTHENTICATION", "INTERNET_BANKING_2FA", "MOBILE_BANKING_2FA"], maxNominees: 4, modesSupported: ["SIMULTANEOUS", "SUCCESSIVE"] };
const HOLDER: JsonObject = { partyId: "PTY-1", role: "HOLDER", entityClass: "INDIVIDUAL_RESIDENT", name: "Kamala Iyer", dateOfBirth: "1961-03-04", identifiers: [{ type: "PAN", value: "ABCPI1234K" }] };
const adult = (partyId: string, share?: number, extra: JsonObject = {}): JsonObject => ({ partyId, role: "NOMINEE", entityClass: "INDIVIDUAL_RESIDENT", residencyStatus: "RESIDENT", name: partyId, dateOfBirth: "1990-11-02", relationshipToHolder: "SON", ...(share !== undefined ? { nomineeAllocationPercent: share } : {}), ...extra });
const minor = (partyId: string, share?: number): JsonObject => ({ ...adult(partyId, share), entityClass: "INDIVIDUAL_MINOR", dateOfBirth: "2015-08-14", relationshipToHolder: "GRANDCHILD" });
const appointee = (partyId: string, actsFor: string, extra: JsonObject = {}): JsonObject => ({ partyId, role: "APPOINTEE", entityClass: "INDIVIDUAL_RESIDENT", residencyStatus: "RESIDENT", name: partyId, dateOfBirth: "1990-11-02", relationshipToHolder: "FATHER", actsFor, ...extra });
const check = (n: JsonObject, caps: JsonObject = CAPS) => nominationProblem({ capture: capture(), ...n }, caps, [HOLDER], RECEIVED);
const expectCode = (n: JsonObject, code: string, fieldPath: string, caps?: JsonObject) => {
  const p = check(n, caps);
  assert.ok(p, `expected ${code}, got none`);
  assert.deepEqual([p.code, p.fieldPath], [code, fieldPath], p.message);
};

describe("nomination checks", () => {
  it("accepts the spec's examples: two shares, a minor with an appointee, a successive nomination", () => {
    assert.equal(check({ mode: "SIMULTANEOUS", nominees: [adult("PTY-2", 60), adult("PTY-3", 40)] }), undefined);
    assert.equal(check({ mode: "SIMULTANEOUS", nominees: [adult("PTY-2", 60), minor("PTY-4", 40)], appointees: [appointee("PTY-5", "PTY-4")] }), undefined);
    assert.equal(check({ mode: "SUCCESSIVE", nominees: [adult("PTY-3", undefined, { sequence: 1 }), adult("PTY-2", undefined, { sequence: 2 })] }), undefined);
    assert.equal(check({ nominees: [adult("PTY-2", 100)] }), undefined, "an absent mode is SIMULTANEOUS");
  });
  it("FD-PROTOCOL-0013: more nominees than the scheme's maxNominees, naming the first over it", () => {
    expectCode({ nominees: [adult("A", 40), adult("B", 30), adult("C", 30)] }, "FD-PROTOCOL-0013", "/message/nominees/2", { ...CAPS, maxNominees: 2 });
  });
  it("FD-PROTOCOL-0016: a mode outside modesSupported", () => {
    expectCode({ mode: "SUCCESSIVE", nominees: [adult("A", undefined, { sequence: 1 })] }, "FD-PROTOCOL-0016", "/message/mode", { ...CAPS, modesSupported: ["SIMULTANEOUS"] });
  });
  it("FD-PROTOCOL-0019: an authentication method outside authenticationMethodsAccepted", () => {
    const p = nominationProblem({ capture: capture("WET_SIGNATURE"), nominees: [adult("A", 100)] }, CAPS, [HOLDER], RECEIVED);
    assert.deepEqual([p?.code, p?.fieldPath], ["FD-PROTOCOL-0019", "/message/capture/authenticationMethod"]);
  });
  it("FD-PROTOCOL-0014: shares that do not total 100 or have more than two decimals; successive numbering with a gap or a repeat", () => {
    expectCode({ nominees: [adult("A", 60), adult("B", 30)] }, "FD-PROTOCOL-0014", "/message/nominees/1");
    expectCode({ nominees: [adult("A", 33.333), adult("B", 66.667)] }, "FD-PROTOCOL-0014", "/message/nominees/0");
    assert.equal(check({ nominees: [adult("A", 33.33), adult("B", 33.33), adult("C", 33.34)] }), undefined, "two decimals totalling exactly 100");
    expectCode({ mode: "SUCCESSIVE", nominees: [adult("A", undefined, { sequence: 1 }), adult("B", undefined, { sequence: 1 })] }, "FD-PROTOCOL-0014", "/message/nominees/1");
    expectCode({ mode: "SUCCESSIVE", nominees: [adult("A", undefined, { sequence: 1 }), adult("B", undefined, { sequence: 3 })] }, "FD-PROTOCOL-0014", "/message/nominees/1");
  });
  it("FD-PROTOCOL-0015: a nominee who is the holder, or whose dateOfBirth contradicts INDIVIDUAL_MINOR", () => {
    expectCode({ nominees: [adult("A", 50), adult("B", 50, { identifiers: [{ type: "PAN", value: "ABCPI1234K" }] })] }, "FD-PROTOCOL-0015", "/message/nominees/1");
    expectCode({ nominees: [adult("A", 50), { ...minor("B", 50), dateOfBirth: "1990-01-01" }] }, "FD-PROTOCOL-0015", "/message/nominees/1/dateOfBirth");
    expectCode({ nominees: [{ ...adult("A", 100), dateOfBirth: "2015-08-14" }] }, "FD-PROTOCOL-0015", "/message/nominees/0/dateOfBirth");
  });
  it("FD-PROTOCOL-0018: an appointee for no minor, a second for one minor, a minor appointee, the holder", () => {
    expectCode({ nominees: [adult("A", 60), minor("M", 40)], appointees: [appointee("P", "A")] }, "FD-PROTOCOL-0018", "/message/appointees/0/actsFor");
    expectCode({ nominees: [adult("A", 60), minor("M", 40)], appointees: [appointee("P", "M"), appointee("Q", "M")] }, "FD-PROTOCOL-0018", "/message/appointees/1/actsFor");
    expectCode({ nominees: [adult("A", 60), minor("M", 40)], appointees: [appointee("P", "M", { dateOfBirth: "2012-01-01" })] }, "FD-PROTOCOL-0018", "/message/appointees/0/dateOfBirth");
    expectCode({ nominees: [adult("A", 60), minor("M", 40)], appointees: [appointee("P", "M", { identifiers: [{ type: "PAN", value: "ABCPI1234K" }] })] }, "FD-PROTOCOL-0018", "/message/appointees/0");
  });
  it("FD-PROTOCOL-0017: a minor without an appointee only where the scheme requires one", () => {
    const n = { nominees: [adult("A", 60), minor("M", 40)] };
    assert.equal(check(n), undefined, "appointeeForMinorNominee OPTIONAL");
    expectCode(n, "FD-PROTOCOL-0017", "/message/nominees/1", { ...CAPS, appointeeForMinorNominee: "REQUIRED" });
    assert.equal(check({ ...n, appointees: [appointee("P", "M")] }, { ...CAPS, appointeeForMinorNominee: "REQUIRED" }), undefined);
  });
  it("judges minority on the nomination date: the day of capture.capturedAt, else the day received", () => {
    assert.equal(isMinorOn(parseDate("2008-09-18"), parseDate("2026-09-17")), true, "the day before the 18th birthday");
    assert.equal(isMinorOn(parseDate("2008-09-18"), parseDate("2026-09-18")), false, "on the 18th birthday");
    assert.deepEqual(nominationDate({ capture: capture() }, RECEIVED), parseDate("2026-09-17"));
    assert.deepEqual(nominationDate({}, RECEIVED), RECEIVED);
  });
});
