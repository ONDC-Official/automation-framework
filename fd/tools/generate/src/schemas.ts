import type { Json, JsonObject, LoadedSpec } from "@ondc-fd/fd-spec";
import { deref, getAt, listActions } from "@ondc-fd/fd-spec";
import { computeBundleHash, SCHEMA_BUNDLE_FORMAT, SCHEMA_BUNDLE_ID } from "@ondc-fd/fd-schemas/format";
import type { SchemaBundle } from "@ondc-fd/fd-schemas/format";
import { GenerateError } from "./errors-util.ts";

const COMPONENT_PREFIX = "#/components/schemas/";

/**
 * Copies a schema, rewriting every `$ref` from `#/components/schemas/X` to `#/$defs/X`. Any
 * other reference inside a schema cannot be carried into a self-contained bundle, so it fails.
 */
function rewrite(node: Json, at: string): Json {
  if (Array.isArray(node)) return node.map((c, i) => rewrite(c, `${at}/${i}`));
  if (node === null || typeof node !== "object") return node;
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "$ref") {
      if (typeof v !== "string" || !v.startsWith(COMPONENT_PREFIX)) {
        throw new GenerateError(`${at}: schema reference ${JSON.stringify(v)} is not to #/components/schemas`);
      }
      out[k] = `#/$defs/${v.slice(COMPONENT_PREFIX.length)}`;
    } else {
      out[k] = rewrite(v, `${at}/${k}`);
    }
  }
  return out;
}

const MEDIA = "application~1json";

function bodySchema(doc: JsonObject, holder: Json | undefined, at: string): Json {
  const resolved = deref(doc, holder);
  const schema = resolved === undefined ? undefined : getAt(resolved, `/content/${MEDIA}/schema`);
  if (schema === undefined) throw new GenerateError(`${at}: no application/json schema`);
  return rewrite(schema, at);
}

/**
 * One self-contained JSON Schema 2020-12 document: every component schema under `$defs`, and
 * per action its request body schema and, for a SYNC action, its 200 answer schema.
 */
export function buildSchemaBundle(spec: LoadedSpec): SchemaBundle {
  const doc = spec.doc;
  const components = getAt(doc, "/components/schemas");
  if (!components || typeof components !== "object" || Array.isArray(components)) throw new GenerateError("no components.schemas");
  const $defs: JsonObject = {};
  for (const [name, schema] of Object.entries(components)) $defs[name] = rewrite(schema, `/components/schemas/${name}`);

  const actions: JsonObject = {};
  for (const e of listActions(doc)) {
    const entry: JsonObject = {};
    if (e.op["requestBody"] !== undefined) entry["request"] = bodySchema(doc, e.op["requestBody"], `${e.at}/requestBody`);
    if (e.mode === "SYNC") entry["response"] = bodySchema(doc, getAt(e.op, "/responses/200"), `${e.at}/responses/200`);
    actions[e.action!] = entry;
  }
  const gatewayNack = bodySchema(doc, getAt(doc, "/components/responses/GatewayNack"), "/components/responses/GatewayNack");

  const partial = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: SCHEMA_BUNDLE_ID,
    bundleFormat: SCHEMA_BUNDLE_FORMAT,
    spec: { version: String(getAt(doc, "/info/version")), sha256: spec.sha256 },
    $defs,
    actions,
    gatewayNack,
  };
  return { ...partial, bundleHash: computeBundleHash(partial as Omit<SchemaBundle, "bundleHash">) } as SchemaBundle;
}
