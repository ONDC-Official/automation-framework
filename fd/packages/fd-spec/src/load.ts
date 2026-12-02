import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseDocument } from "yaml";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export interface LoadedSpec {
  /** The parsed OpenAPI document. */
  doc: JsonObject;
  /** SHA-256 of the raw file bytes, lower-case hex. */
  sha256: string;
  path: string;
}

export class SpecPinError extends Error {}
export class SpecParseError extends Error {}

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Reads the pin file written by `shasum -a 256` (`<hex>  <name>`). Only the hash is used.
 */
export function readPin(pinPath: string): string {
  const text = readFileSync(pinPath, "utf8").trim();
  const hash = text.split(/\s+/)[0] ?? "";
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new SpecPinError(`pin file ${pinPath} holds no SHA-256: "${text}"`);
  return hash;
}

/**
 * Parses YAML strictly: duplicate keys and any parse error fail the load, so a malformed spec
 * can never be read "mostly right".
 */
export function parseSpecText(text: string, path = "<inline>"): JsonObject {
  const document = parseDocument(text, { uniqueKeys: true, prettyErrors: true, merge: false });
  if (document.errors.length > 0) {
    throw new SpecParseError(`${path}: ${document.errors.map((e) => e.message).join("; ")}`);
  }
  const value = document.toJS({ maxAliasCount: -1 }) as unknown;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new SpecParseError(`${path}: top level is not a mapping`);
  }
  return value as JsonObject;
}

/**
 * Loads the spec and, when `pinPath` is given, refuses it unless its bytes hash to the pin.
 */
export function loadSpec(path: string, pinPath?: string): LoadedSpec {
  const bytes = readFileSync(path);
  const sha256 = sha256Hex(bytes);
  if (pinPath !== undefined) {
    const pin = readPin(pinPath);
    if (pin !== sha256) {
      throw new SpecPinError(`spec ${path} hashes to ${sha256}, but the pin says ${pin}`);
    }
  }
  return { doc: parseSpecText(bytes.toString("utf8"), path), sha256, path };
}
