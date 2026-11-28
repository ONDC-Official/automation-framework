import { createHash } from "node:crypto";
import { canonicalJson } from "@ondc-fd/fd-routes";

export const SCHEMA_BUNDLE_FORMAT = "fd-schema-bundle/1";
export const SCHEMA_BUNDLE_ID = "urn:ondc:fd:schema-bundle";

type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };

/**
 * The schema bundle, format `fd-schema-bundle/1`: one self-contained JSON Schema 2020-12
 * document. Every component schema sits under `$defs`; per action, `actions.<action>.request`
 * is its request body schema and, for a SYNC action, `actions.<action>.response` its 200 answer.
 */
export interface SchemaBundle {
  $schema: string;
  $id: string;
  /**
   * The bundle's own format id. Not `format`: the bundle is a JSON Schema document, and at
   * its root `format` would be read as the string-format keyword.
   */
  bundleFormat: string;
  spec: { version: string; sha256: string };
  /** sha256 hex of `canonicalJson` of the bundle without this field. */
  bundleHash: string;
  $defs: { [name: string]: JsonValue };
  actions: { [action: string]: { request?: JsonValue; response?: JsonValue } };
  gatewayNack: JsonValue;
}

export function computeBundleHash(bundle: Omit<SchemaBundle, "bundleHash"> | SchemaBundle): string {
  const { bundleHash: _ignored, ...rest } = bundle as SchemaBundle;
  void _ignored;
  return createHash("sha256").update(canonicalJson(rest)).digest("hex");
}
