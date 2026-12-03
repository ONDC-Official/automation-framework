/** The workbench issuer's name and licence as the index lists it, and the PANs the issuer knows from its own examples. */
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { Templates } from "@ondc-fd/fd-templates";

/** The workbench issuer's name and licence, as the index lists it. */
export const ISSUER_NAME = "FD Workbench Issuer";
export const ISSUER_LICENCE = "SCB";

/** The PANs among Identifier values (as submitted; a masked value is never a PAN). */
export function panList(identifiers: unknown): string[] {
  return Array.isArray(identifiers) ? (identifiers as JsonObject[]).filter((i) => i["type"] === "PAN" && typeof i["value"] === "string").map((i) => String(i["value"])) : [];
}

/** The worked journey holder's PAN, from the spec's own party_submit example (P-10). */
export function workedJourneyPan(t: Templates["templates"]): string | undefined {
  const parties = (((t["party_submit"]?.request?.body as JsonObject | undefined)?.["message"] as JsonObject | undefined)?.["parties"] as JsonObject[] | undefined) ?? [];
  return parties.flatMap((p) => panList(p["identifiers"]))[0];
}
