/**
 * Declared field constraints (`ParticipantCapabilities.fieldConstraints`, `Schema.property`):
 * the mock issuer enforces its own, and the mock investor app breaks one on purpose
 * (`scenario.fieldLimit`). A field is found by its property name in the message.
 */
import { isRecord } from "../json.js";

/** One declared constraint: `field` is `Schema.property`; the bounds are the participant's own, tighter than the spec's. */
export interface FieldConstraint {
  field: string;
  maxLength?: number;
  minLength?: number;
  pattern?: string;
  enumSubset?: string[];
}

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Every string under the property, with its JSON Pointer from `message`. */
function locate(node: Json, prop: string, ptr = "/message"): { ptr: string; parent: Json; key: string | number }[] {
  const out: { ptr: string; parent: Json; key: string | number }[] = [];
  if (Array.isArray(node)) node.forEach((v, i) => out.push(...locate(v, prop, `${ptr}/${i}`)));
  else if (isRecord(node))
    for (const [k, v] of Object.entries(node)) {
      if (k === prop && typeof v === "string") out.push({ ptr: `${ptr}/${k}`, parent: node, key: k });
      else out.push(...locate(v, prop, `${ptr}/${k}`));
    }
  return out;
}

/** The property part of `Schema.property` (the schema name only scopes the declaration). */
const propOf = (c: FieldConstraint): string => c.field.split(".")[1] ?? c.field;

/** Why a value breaks the constraint, or undefined. */
function breach(value: string, c: FieldConstraint): string | undefined {
  if (typeof c.maxLength === "number" && value.length > c.maxLength) return `longer than ${c.maxLength} characters`;
  if (typeof c.minLength === "number" && value.length < c.minLength) return `shorter than ${c.minLength} characters`;
  if (typeof c.pattern === "string" && !new RegExp(c.pattern).test(value)) return `does not match ${c.pattern}`;
  if (Array.isArray(c.enumSubset) && !c.enumSubset.includes(value)) return `is not one of ${c.enumSubset.join(", ")}`;
  return undefined;
}

/** The first value in the message outside a declared constraint. */
export function fieldLimitProblem(message: Json, constraints: unknown): { fieldPath: string; message: string } | undefined {
  for (const c of Array.isArray(constraints) ? (constraints as FieldConstraint[]) : []) {
    if (!isRecord(c) || typeof c.field !== "string") continue;
    for (const at of locate(message, propOf(c))) {
      const why = breach(at.parent[at.key] as string, c);
      if (why) return { fieldPath: at.ptr, message: `${c.field} ${why} (declared fieldConstraints)` };
    }
  }
  return undefined;
}

/** Sets the first value under the constraint's property outside it; false if none is carried. */
export function breakFieldLimit(message: Json, c: FieldConstraint): boolean {
  const at = locate(message, propOf(c))[0];
  if (!at) return false;
  const cur = String(at.parent[at.key]);
  // One character over the maximum, padded from the current value so it stays plausible.
  if (typeof c.maxLength === "number") at.parent[at.key] = (cur + "X".repeat(c.maxLength + 1)).slice(0, c.maxLength + 1);
  // One under the minimum; a minimum of 1 cannot be undercut by truncation without emptying it.
  else if (typeof c.minLength === "number" && c.minLength > 1) at.parent[at.key] = cur.slice(0, c.minLength - 1);
  else if (Array.isArray(c.enumSubset)) at.parent[at.key] = `NOT_${c.enumSubset[0] ?? "LISTED"}`;
  // A value no realistic identifier pattern accepts.
  else if (typeof c.pattern === "string") at.parent[at.key] = "~~";
  else return false;
  return true;
}
