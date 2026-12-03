/** Masks an account for the issuer's answers: only the last four characters show. */
import type { JsonObject } from "@ondc-fd/fd-transport";
import { clone } from "./convert.ts";

export function maskOf(value: string): string {
  return value.length <= 4 ? "X".repeat(value.length) : "X".repeat(value.length - 4) + value.slice(-4);
}

export function maskAccount(a: JsonObject): JsonObject {
  const out = clone<JsonObject>(a);
  if (typeof out["accountNumber"] === "string") out["maskedAccountNumber"] = maskOf(out["accountNumber"] as string);
  delete out["accountNumber"];
  if (typeof out["vpa"] === "string") {
    const vpa = out["vpa"] as string;
    out["maskedAccountNumber"] = maskOf(vpa.split("@")[0] ?? vpa);
  }
  return out;
}
