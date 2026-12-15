/**
 * JSON Schema 2020-12 validation of message bodies against the spec's own operation schemas,
 * with ajv (a dev dependency). The formats the spec uses are checked too: ajv-formats is not a
 * dependency, so the few that matter are defined here.
 */
import Ajv2020Module from "ajv/dist/2020.js";
import { actionOf, deref, isRecord, specOperations } from "../src/index.js";
import { SPEC } from "./helpers.js";

interface Validator {
  (data: unknown): boolean;
  errors?: { instancePath: string; message?: string; params?: unknown }[] | null;
}
const Ajv2020 = ((Ajv2020Module as unknown as { default?: unknown }).default ?? Ajv2020Module) as new (opts: object) => {
  addSchema(schema: object): void;
  addFormat(name: string, format: RegExp | ((s: string) => boolean)): void;
  getSchema(ref: string): Validator | undefined;
};

const ID = "https://fd.example/spec.json";
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addFormat("uuid", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
ajv.addFormat("date-time", (s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(s) && !Number.isNaN(Date.parse(s)));
ajv.addFormat("date", (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)));
ajv.addFormat("hostname", /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/);
ajv.addFormat("uri", (s) => URL.canParse(s));
ajv.addFormat("email", /^[^@\s]+@[^@\s]+\.[^@\s]+$/);
const { openapi: _o, info: _i, ...rest } = SPEC as Record<string, unknown>;
ajv.addSchema({ $id: ID, ...rest });

function ref(pointer: string): string {
  return `${ID}#${pointer
    .split("/")
    .map((t) => encodeURIComponent(t).replace(/%7E/g, "~"))
    .join("/")}`;
}

/** The pointer of the media schema under a requestBody or response, following `$ref`s. */
function mediaSchemaPointer(holderPtr: string, holder: unknown): string | undefined {
  let ptr = holderPtr;
  let node = holder;
  while (isRecord(node) && typeof node.$ref === "string") {
    ptr = node.$ref.slice(1);
    node = deref(SPEC, node);
  }
  const media = isRecord(node) && isRecord(node.content) ? node.content["application/json"] : undefined;
  return isRecord(media) && media.schema !== undefined ? `${ptr}/content/application~1json/schema` : undefined;
}

const cache = new Map<string, Validator>();

/** The validator for an action's body: `request` (request, callback or webhook body) or `response` (the 200 answer). */
export function validatorFor(action: string, leg: "request" | "response"): Validator {
  const key = `${action}:${leg}`;
  const held = cache.get(key);
  if (held) return held;
  const operation = specOperations(SPEC).find((op) => actionOf(op) === action);
  if (!operation) throw new Error(`no operation for ${action}`);
  const ptr =
    leg === "request"
      ? mediaSchemaPointer(`${operation.pointer}/requestBody`, operation.op.requestBody)
      : mediaSchemaPointer(`${operation.pointer}/responses/200`, isRecord(operation.op.responses) ? operation.op.responses["200"] : undefined);
  if (!ptr) throw new Error(`${action} has no ${leg} schema`);
  const validate = ajv.getSchema(ref(ptr));
  if (!validate) throw new Error(`cannot compile the ${leg} schema of ${action}`);
  cache.set(key, validate);
  return validate;
}

/** The schema errors of a body, as readable strings (`[]` when valid). */
export function schemaErrors(action: string, leg: "request" | "response", body: unknown): string[] {
  const validate = validatorFor(action, leg);
  if (validate(body)) return [];
  return (validate.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? ""} ${JSON.stringify(e.params ?? {})}`);
}

/** The validator for a component schema (`Scheme`, `Party`…). */
export function componentErrors(name: string, value: unknown): string[] {
  const validate = ajv.getSchema(`${ID}#/components/schemas/${name}`);
  if (!validate) throw new Error(`no component schema ${name}`);
  if (validate(value)) return [];
  return (validate.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? ""} ${JSON.stringify(e.params ?? {})}`);
}
