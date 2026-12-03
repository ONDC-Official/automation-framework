/**
 * The website's payload validation (Schema Validation page, Protocol Playground) for FD: the api-service's
 * `POST <api-service>/<domain>/<version>/test/<action>`, answered by the FD workbench for FD as the
 * api-service answers it for a Beckn domain: an ACK when the payload is valid, otherwise a NACK whose
 * `error.message` lists one problem per line as `<json pointer>: <problem>`, which the website parses
 * and highlights in the editor.
 *
 * The checks are those of a pasted payload: L0, the action's request schema (every error, not just
 * the first); L1, the action's rules in FD's build (`x-validations`, fd/spec/validations: JVAL, run by
 * jval.ts), which include the context naming FD's domain, version and the action. Who signed it,
 * whether it is addressed to this workbench, its message_id and its time window belong to a delivered
 * message and are checked when one arrives.
 */
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import type { JvalTest } from "../validations/index.ts";
import { runTests } from "../validations/index.ts";
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import type { Route } from "@ondc-fd/fd-routes";
import type { FdValidator } from "@ondc-fd/fd-schemas";
import type { ErrorObject } from "ajv";

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
/** Composite keywords whose own message repeats the leaves under them. */
const NOISE = new Set(["oneOf", "anyOf", "allOf", "if", "then", "else", "not"]);

export function schemaLines(errors: ErrorObject[]): string[] {
  const leaf = errors.filter((e) => !NOISE.has(e.keyword));
  const lines = (leaf.length ? leaf : errors).map((e) => {
    const missing = e.keyword === "required" ? `/${String((e.params as { missingProperty?: string }).missingProperty)}` : "";
    const extra = e.keyword === "additionalProperties" ? `/${String((e.params as { additionalProperty?: string }).additionalProperty)}` : "";
    const allowed = e.keyword === "enum" ? `: ${JSON.stringify((e.params as { allowedValues?: unknown[] }).allowedValues)}` : "";
    return `${e.instancePath}${missing}${extra || ""}`.replace(/^$/, "/") + `: ${e.message ?? e.keyword}${allowed}`;
  });
  return [...new Set(lines)];
}

export interface ValidateDeps {
  routes: Route[];
  validator: FdValidator;
  codes: ErrorCodes;
  /** The L1 rules of an action (FD's build `x-validations._TESTS_[action]`). */
  rules: (action: string) => Promise<JvalTest[]>;
}

/** FD's L1 rules from its build in automation-db (cached a minute), or from fd/spec without one. */
export function ruleSource(db: { url: string; apiKey?: string } | undefined, domain: string, version: string): (action: string) => Promise<JvalTest[]> {
  let cache: { at: number; tests: Promise<Record<string, JvalTest[]>> } | undefined;
  const load = async (): Promise<Record<string, JvalTest[]>> => {
    if (!db) {
      const local = parse(readFileSync(new URL("../../../../spec/validations/index.yaml", import.meta.url), "utf8"), { maxAliasCount: -1 }) as { _TESTS_: Record<string, JvalTest[]> };
      return local._TESTS_;
    }
    const url = `${db.url.replace(/\/+$/, "")}/protocol-specs/specs/${encodeURIComponent(domain)}/${encodeURIComponent(version)}?include=validations`;
    const r = await fetch(url, { headers: db.apiKey ? { "x-api-key": db.apiKey } : {} });
    if (!r.ok) throw new Error(`automation-db has no ${domain} ${version} build (${url}: HTTP ${r.status})`);
    const body = (await r.json()) as { validations?: { validations?: { _TESTS_?: Record<string, JvalTest[]> } } };
    return body.validations?.validations?._TESTS_ ?? {};
  };
  return async (action) => {
    if (!cache || Date.now() - cache.at > 60_000) {
      cache = { at: Date.now(), tests: load() };
      cache.tests.catch(() => (cache = undefined));
    }
    return (await cache.tests)[action] ?? [];
  };
}

/** The api-service's answer to `test/<action>` for `body`. */
export async function validatePayload(deps: ValidateDeps, action: string, body: unknown): Promise<Record<string, unknown>> {
  const ack = (status: "ACK" | "NACK") => ({ message: { ack: { status } } });
  const nack = (transport: string, lines: string[]) => {
    const code = deps.codes.transport(transport);
    return { ...ack("NACK"), error: { code: code.code, type: "JSON-SCHEMA-ERROR", message: lines.join("\n") } };
  };
  const route = deps.routes.find((r) => r.action === action);
  if (!route) return nack("SCHEMA_VIOLATION", [`/context/action: ${action} is not an FD action`]);
  if (route.method === "GET") return nack("SCHEMA_VIOLATION", [`/: ${action} is a GET read and has no body to validate; its parameters are in the path (${route.path})`]);
  if (!isObj(body)) return nack("BODY_NOT_JSON", ["/: the payload is not a JSON object"]);

  const lines: string[] = [];
  const schema = deps.validator.request(action, body);
  if (!schema.valid) lines.push(...schemaLines(schema.errors));
  const failed = runTests(await deps.rules(action), body);
  const seen = new Set(lines.map((l) => l.slice(0, l.indexOf(":"))));
  for (const f of failed) {
    // A field the schema already reported is not listed twice.
    if (seen.has(f.pointer)) continue;
    lines.push(`${f.pointer}: ${f.name}: ${describeRule(f.rule)}`);
  }
  return lines.length ? nack(schema.valid ? "ACTION_PATH_MISMATCH" : "SCHEMA_VIOLATION", lines) : ack("ACK");
}

export const describeRule = (rule: string) =>
  rule === "attr are present" ? "must be present" : rule === "attr all in enumList" ? "is not one of the allowed values" : rule === "attr follow regex reg" ? "does not follow the required format" : `fails: ${rule}`;
