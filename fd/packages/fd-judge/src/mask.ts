/**
 * Masks personal data in FD messages before evidence leaves memory: the evidence file and every
 * report. Fields are recognised by name, anywhere in a body, as the spec names them (Party,
 * Address, Contact, account and identifier objects). Masked evidence is for reading: its bytes no
 * longer match the signature, which is checked when the message arrives, before masking.
 *
 *   identifiers[].value, taxIdentificationNumber, mobile, accountNumber   last 4 kept
 *   email, vpa                                                           first letter and the domain kept
 *   dateOfBirth                                                          fully masked
 *   line1, line2, line3, street, landmark                                fully masked
 *   pincode, postalCode                                                  first 2 kept
 *   name and the other person-name fields                                initials kept
 */
import type { Exchange } from "@ondc-fd/fd-edge";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const lastFour = (v: string) => (v.length <= 4 ? "X".repeat(v.length) : "X".repeat(v.length - 4) + v.slice(-4));
const local = (v: string, sep: string) => {
  const at = v.indexOf(sep);
  if (at <= 0) return lastFour(v);
  return `${v[0]}${"*".repeat(Math.max(3, at - 1))}${v.slice(at)}`;
};
const initials = (v: string) =>
  v
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => `${w[0]}${"*".repeat(Math.max(2, w.length - 1))}`)
    .join(" ");

const KEEP_LAST_FOUR = new Set(["taxIdentificationNumber", "mobile", "phone", "accountNumber", "aadhaarNumber", "panNumber"]);
const FULL = new Set(["dateOfBirth", "line1", "line2", "line3", "street", "landmark"]);
const PREFIX_TWO = new Set(["pincode", "postalCode"]);
const NAMES = new Set(["name", "accountHolderName", "fatherName", "motherName", "spouseName", "guardianName", "nameAsPerPan"]);

function maskValue(key: string, v: string, parentKey: string): string | undefined {
  if (key === "value" && parentKey === "identifiers") return lastFour(v);
  if (KEEP_LAST_FOUR.has(key)) return lastFour(v);
  if (key === "email") return local(v, "@");
  if (key === "vpa") return local(v, "@");
  if (FULL.has(key)) return "[masked]";
  if (PREFIX_TWO.has(key)) return v.slice(0, 2) + "X".repeat(Math.max(0, v.length - 2));
  if (NAMES.has(key)) return initials(v);
  return undefined;
}

/** A copy of `value` with personal data masked. */
export function maskJson<T>(value: T): T {
  const walk = (node: Json, key: string, parentKey: string): Json => {
    if (typeof node === "string") return maskValue(key, node, parentKey) ?? node;
    if (Array.isArray(node)) return node.map((c) => walk(c, key, parentKey));
    if (node !== null && typeof node === "object") {
      const out: { [k: string]: Json } = {};
      // `name` is a person's name only on parties and accounts, not on schemes, nominations' modes or documents' file names.
      const personal = "partyId" in node || "role" in node || "entityClass" in node || "accountNumber" in node || "vpa" in node || "relationship" in node;
      for (const [k, v] of Object.entries(node)) out[k] = k === "name" && !personal ? v : walk(v, k, key);
      return out;
    }
    return node;
  };
  return walk(value as Json, "", "") as T;
}

/** A JSON text with personal data masked; text that is not JSON is returned as it is. */
export function maskText(text: string): string {
  if (!text) return text;
  try {
    return JSON.stringify(maskJson(JSON.parse(text) as Json));
  } catch {
    return text;
  }
}

/** An exchange with both bodies masked (headers and timings kept). */
export function maskExchange(e: Exchange): Exchange {
  return { ...e, requestBody: maskText(e.requestBody), responseBody: maskText(e.responseBody) };
}
