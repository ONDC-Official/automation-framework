/**
 * The issuer's checks on a nomination (nominee_register, and a NOMINEE_UPDATE), against what its
 * scheme declares in `capabilities.nomination`. The schema already checks the shape: at most four
 * nominees, nominees and appointees as individuals, which fields each mode requires and forbids. These
 * are the checks the spec leaves to the issuer (Nomination, errors.yaml "Nomination"; issuer guide,
 * "Account linkage and nominees"): rejected, never truncated, each with its PROTOCOL code and a
 * fieldPath.
 *
 *   FD-PROTOCOL-0013 NOMINEE_LIMIT_EXCEEDED          more nominees than four or than maxNominees
 *   FD-PROTOCOL-0016 NOMINATION_MODE_NOT_SUPPORTED   a mode outside modesSupported
 *   FD-PROTOCOL-0019 NOMINATION_AUTHENTICATION_INSUFFICIENT  a method outside authenticationMethodsAccepted
 *   FD-PROTOCOL-0014 NOMINEE_ALLOCATION_INVALID      SIMULTANEOUS shares not totalling exactly 100 or
 *                                                    with more than two decimals; SUCCESSIVE numbering
 *                                                    with a gap or a repeat
 *   FD-PROTOCOL-0015 NOMINEE_INVALID                 not an individual, the holder, or a dateOfBirth
 *                                                    that contradicts INDIVIDUAL_MINOR
 *   FD-PROTOCOL-0018 APPOINTEE_INVALID               names no minor nominee of this nomination, is a
 *                                                    minor, is the holder, or is the second for one minor
 *   FD-PROTOCOL-0017 APPOINTEE_REQUIRED              a minor nominee without an appointee, where the
 *                                                    scheme declares appointeeForMinorNominee: REQUIRED
 *
 * Minority is judged from the date of birth on the nomination date: the day of `capture.capturedAt`
 * (India time, as the timestamp states it), else the business date the issuer received it.
 */
import { randomUUID } from "node:crypto";
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { CivilDate } from "@ondc-fd/fd-calculations";
import { addMonths, compareDates, parseDate } from "@ondc-fd/fd-calculations";
import type { Err } from "./records.ts";

const isObj = (v: unknown): v is JsonObject => v !== null && typeof v === "object" && !Array.isArray(v);
const INDIVIDUAL = new Set(["INDIVIDUAL_RESIDENT", "INDIVIDUAL_NRI", "INDIVIDUAL_MINOR"]);
const STATUTORY_MAX = 4;

/** Whether someone born on `dob` is under 18 on `on`. */
export function isMinorOn(dob: CivilDate, on: CivilDate): boolean {
  return compareDates(addMonths(dob, 18 * 12), on) > 0;
}

/** The nomination date: the day of capture.capturedAt, else `received`. */
export function nominationDate(n: JsonObject, received: CivilDate): CivilDate {
  const at = isObj(n["capture"]) ? (n["capture"] as JsonObject)["capturedAt"] : undefined;
  if (typeof at === "string" && /^\d{4}-\d{2}-\d{2}/.test(at)) {
    try {
      return parseDate(at.slice(0, 10));
    } catch {
      /* not a date: fall back */
    }
  }
  return received;
}

const dobOf = (p: JsonObject): CivilDate | undefined => {
  if (typeof p["dateOfBirth"] !== "string") return undefined;
  try {
    return parseDate(p["dateOfBirth"] as string);
  } catch {
    return undefined;
  }
};

/** Whether party `p` is one of the holders: the same partyId, or an identifier of the same type and value. */
function isHolder(p: JsonObject, holders: JsonObject[]): boolean {
  const ids = (x: JsonObject) => ((x["identifiers"] as JsonObject[] | undefined) ?? []).filter(isObj).map((i) => `${String(i["type"])}:${String(i["value"])}`);
  const mine = new Set(ids(p));
  return holders.some((h) => (p["partyId"] !== undefined && h["partyId"] === p["partyId"]) || ids(h).some((id) => mine.has(id)));
}

/** Whether `v` has at most two decimals. */
const twoDecimals = (v: number) => Math.abs(Math.round(v * 100) - v * 100) < 1e-9;

/**
 * The first problem with nomination `n` (the message of a nominee_register, or the `nomination` of a
 * NOMINEE_UPDATE), or undefined. `base` is its JSON pointer ("/message" or
 * "/message/servicingRequest/payload/nomination"); `caps` is the scheme's capabilities.nomination;
 * `holders` the application's HOLDER parties; `received` the business date it arrived.
 */
export function nominationProblem(n: JsonObject, caps: JsonObject | undefined, holders: JsonObject[], received: CivilDate, base = "/message"): Err | undefined {
  const nominees = ((n["nominees"] as unknown[]) ?? []).filter(isObj) as JsonObject[];
  const appointees = ((n["appointees"] as unknown[]) ?? []).filter(isObj) as JsonObject[];
  const c = caps ?? {};
  const on = nominationDate(n, received);

  // 0013: the statutory ceiling of four, and the scheme's own.
  const declaredMax = typeof c["maxNominees"] === "number" ? (c["maxNominees"] as number) : STATUTORY_MAX;
  const max = Math.min(STATUTORY_MAX, declaredMax);
  if (nominees.length > max) {
    return { code: "FD-PROTOCOL-0013", message: `${nominees.length} nominees; the scheme accepts at most ${max}`, fieldPath: `${base}/nominees/${max}` };
  }

  // 0016: the mode (absent means SIMULTANEOUS).
  const mode = typeof n["mode"] === "string" ? (n["mode"] as string) : "SIMULTANEOUS";
  const modes = Array.isArray(c["modesSupported"]) ? (c["modesSupported"] as string[]) : undefined;
  if (modes && !modes.includes(mode)) {
    return { code: "FD-PROTOCOL-0016", message: `mode ${mode} is not in the scheme's modesSupported (${modes.join(", ")})`, fieldPath: `${base}/mode` };
  }

  // 0019: how the depositor authenticated it.
  const methods = Array.isArray(c["authenticationMethodsAccepted"]) ? (c["authenticationMethodsAccepted"] as string[]) : undefined;
  const method = isObj(n["capture"]) ? (n["capture"] as JsonObject)["authenticationMethod"] : undefined;
  if (methods && typeof method === "string" && !methods.includes(method)) {
    return { code: "FD-PROTOCOL-0019", message: `authenticationMethod ${method} is not in the scheme's authenticationMethodsAccepted (${methods.join(", ")})`, fieldPath: `${base}/capture/authenticationMethod` };
  }

  // 0014: the allocation for the mode.
  if (mode === "SIMULTANEOUS") {
    let hundredths = 0;
    for (let i = 0; i < nominees.length; i++) {
      const share = nominees[i]!["nomineeAllocationPercent"];
      if (typeof share !== "number" || !(share > 0) || !twoDecimals(share)) {
        return { code: "FD-PROTOCOL-0014", message: `a SIMULTANEOUS share is more than 0 with at most two decimals, not ${JSON.stringify(share)}`, fieldPath: `${base}/nominees/${i}` };
      }
      hundredths += Math.round(share * 100);
    }
    if (hundredths !== 10_000) {
      return { code: "FD-PROTOCOL-0014", message: `SIMULTANEOUS shares total ${(hundredths / 100).toFixed(2)}, not exactly 100`, fieldPath: `${base}/nominees/${nominees.length - 1}` };
    }
  } else {
    const seen = new Set<number>();
    for (let i = 0; i < nominees.length; i++) {
      const s = nominees[i]!["sequence"];
      if (!Number.isInteger(s) || (s as number) < 1 || (s as number) > nominees.length || seen.has(s as number)) {
        return { code: "FD-PROTOCOL-0014", message: `SUCCESSIVE sequence runs 1 to ${nominees.length} with no gap or repeat; ${JSON.stringify(s)} breaks it`, fieldPath: `${base}/nominees/${i}` };
      }
      seen.add(s as number);
    }
  }

  // 0015: each nominee.
  const minors = new Set<string>();
  for (let i = 0; i < nominees.length; i++) {
    const p = nominees[i]!;
    const where = `${base}/nominees/${i}`;
    if (!INDIVIDUAL.has(String(p["entityClass"]))) return { code: "FD-PROTOCOL-0015", message: `a nominee is an individual, not ${String(p["entityClass"])}`, fieldPath: where };
    if (isHolder(p, holders)) return { code: "FD-PROTOCOL-0015", message: "a nominee is not the holder", fieldPath: where };
    const dob = dobOf(p);
    if (!dob) return { code: "FD-PROTOCOL-0015", message: "a nominee carries a dateOfBirth", fieldPath: `${where}/dateOfBirth` };
    const minor = isMinorOn(dob, on);
    if (minor !== (p["entityClass"] === "INDIVIDUAL_MINOR")) {
      return { code: "FD-PROTOCOL-0015", message: `dateOfBirth ${String(p["dateOfBirth"])} makes the nominee ${minor ? "a minor" : "an adult"} on the nomination date, which contradicts entityClass ${String(p["entityClass"])}`, fieldPath: `${where}/dateOfBirth` };
    }
    if (minor && typeof p["partyId"] === "string") minors.add(p["partyId"] as string);
  }

  // 0018: each appointee.
  const covered = new Set<string>();
  for (let i = 0; i < appointees.length; i++) {
    const a = appointees[i]!;
    const where = `${base}/appointees/${i}`;
    const minor = typeof a["actsFor"] === "string" ? (a["actsFor"] as string) : "";
    if (!minors.has(minor)) return { code: "FD-PROTOCOL-0018", message: `actsFor ${JSON.stringify(a["actsFor"])} names no minor nominee of this nomination`, fieldPath: `${where}/actsFor` };
    if (covered.has(minor)) return { code: "FD-PROTOCOL-0018", message: `minor nominee ${minor} already has an appointee`, fieldPath: `${where}/actsFor` };
    const dob = dobOf(a);
    if (a["entityClass"] === "INDIVIDUAL_MINOR" || (dob && isMinorOn(dob, on))) return { code: "FD-PROTOCOL-0018", message: "an appointee is 18 or over on the nomination date", fieldPath: `${where}/dateOfBirth` };
    if (isHolder(a, holders)) return { code: "FD-PROTOCOL-0018", message: "an appointee is not the holder", fieldPath: where };
    covered.add(minor);
  }

  // 0017: where the scheme requires an appointee for a minor nominee.
  if (c["appointeeForMinorNominee"] === "REQUIRED") {
    for (let i = 0; i < nominees.length; i++) {
      const id = nominees[i]!["partyId"];
      if (typeof id === "string" && minors.has(id) && !covered.has(id)) {
        return { code: "FD-PROTOCOL-0017", message: `minor nominee ${id} has no appointee; the scheme requires one`, fieldPath: `${base}/nominees/${i}` };
      }
    }
  }
  return undefined;
}

/**
 * The issuer's explicit acknowledgement (NomineeAcknowledgement) of a nomination or of the opt-out,
 * at `at`: on on_deposit_booked, and on the on_servicing_request that completes a NOMINEE_UPDATE.
 * It states the mode, each nominee's share or sequence and minority, and each appointee with the
 * minor they act for.
 */
export function nomineeAcknowledgement(nomination: JsonObject | undefined, noNominee: JsonObject | undefined, at: string): JsonObject {
  if (nomination) {
    const n = nomination;
    return {
      acknowledged: true,
      acknowledgedAt: at,
      nomineeRegistrationReference: `NOM-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
      mode: (n["mode"] as string) ?? "SIMULTANEOUS",
      nominees: ((n["nominees"] as JsonObject[]) ?? []).map((p) => ({
        partyId: p["partyId"] as string,
        name: p["name"] as string,
        ...(typeof p["nomineeAllocationPercent"] === "number" ? { allocationPercent: p["nomineeAllocationPercent"] } : {}),
        ...(typeof p["sequence"] === "number" ? { sequence: p["sequence"] } : {}),
        isMinor: p["entityClass"] === "INDIVIDUAL_MINOR",
      })),
      ...(Array.isArray(n["appointees"]) && (n["appointees"] as JsonObject[]).length
        ? { appointees: (n["appointees"] as JsonObject[]).map((p) => ({ partyId: p["partyId"] as string, name: p["name"] as string, actsFor: p["actsFor"] as string })) }
        : {}),
    };
  }
  return { acknowledged: true, acknowledgedAt: at, ...(noNominee ? { noNomineeDeclaration: structuredClone(noNominee) } : {}) };
}
