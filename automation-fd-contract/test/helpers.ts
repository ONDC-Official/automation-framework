/**
 * Test fixtures, all derived from the FD spec itself.
 *
 * The spec defaults to the vendored copy (fd-protocol 28394cb, spec/ondc-fd-protocol.yaml);
 * set FD_SPEC to run the suite against another bundle.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  actionOf,
  deref,
  deriveRouteTable,
  isRecord,
  loadRouteTable,
  parseSpec,
  specOperations,
  type FdRoute,
  type MessageLeg,
  type RouteIndex,
  type SpecDocument,
} from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
export const SPEC_PATH = process.env.FD_SPEC ?? resolve(here, "fixtures/ondc-fd-protocol.yaml");
export const SPEC_TEXT = readFileSync(SPEC_PATH, "utf8");
export const SPEC: SpecDocument = parseSpec(SPEC_TEXT);
export const TABLE = deriveRouteTable(SPEC);
export const ROUTES: RouteIndex = loadRouteTable(TABLE);

export function examples(): Record<string, { value: unknown; summary?: string }> {
  const components = SPEC.components as Record<string, unknown>;
  return components.examples as Record<string, { value: unknown }>;
}

/** A deep copy of a components.examples value. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests poke into worked examples freely
export function example(name: string): Record<string, any> {
  const entry = examples()[name];
  if (!entry) throw new Error(`no example ${name}`);
  return structuredClone(entry.value) as Record<string, any>;
}

/** A deep copy of the example at a JSON Pointer (an inline example object). */
export function inlineExample(ptr: string): Record<string, any> {
  const node = deref(SPEC, { $ref: `#${ptr}` }) as { value: unknown };
  return structuredClone(node.value) as Record<string, any>;
}

export interface ExampleBinding {
  /** components.examples name, or `inline:<pointer>` for an inline example. */
  id: string;
  route: FdRoute;
  leg: MessageLeg;
  /** The response status key the example is listed under (`200`, `202`, `4XX`…). */
  status?: string;
  value: unknown;
}

/**
 * Every (worked example, operation, leg) the spec declares: request bodies (through any
 * requestBodies $ref) and response bodies (through any responses $ref), for requests,
 * callbacks and webhooks alike.
 */
export function exampleBindings(): ExampleBinding[] {
  const out: ExampleBinding[] = [];
  const collect = (route: FdRoute, leg: MessageLeg, holderPtr: string, holder: unknown, status?: string) => {
    let node = holder;
    let ptr = holderPtr;
    while (isRecord(node) && typeof node.$ref === "string") {
      ptr = node.$ref.slice(1);
      node = deref(SPEC, { $ref: node.$ref });
    }
    const media = isRecord(node) && isRecord(node.content) ? node.content["application/json"] : undefined;
    if (!isRecord(media) || !isRecord(media.examples)) return;
    for (const [key, entry] of Object.entries(media.examples)) {
      let id: string;
      let value: unknown;
      if (isRecord(entry) && typeof entry.$ref === "string") {
        id = entry.$ref.split("/").pop() as string;
        value = (deref(SPEC, entry) as { value: unknown }).value;
      } else {
        id = `inline:${ptr}/content/application~1json/examples/${key}`;
        value = (entry as { value: unknown }).value;
      }
      const binding: ExampleBinding = { id, route, leg, value: structuredClone(value) };
      if (status !== undefined) binding.status = status;
      out.push(binding);
    }
  };
  for (const operation of specOperations(SPEC)) {
    const action = actionOf(operation);
    if (!action) continue;
    const route = ROUTES.get(action);
    if (operation.op.requestBody !== undefined) collect(route, "request", `${operation.pointer}/requestBody`, operation.op.requestBody);
    const responses = isRecord(operation.op.responses) ? operation.op.responses : {};
    for (const [status, response] of Object.entries(responses)) {
      collect(route, "response", `${operation.pointer}/responses/${status}`, response, status);
    }
  }
  return out;
}

/** The HTTP status a response example would travel with, from the key it is listed under. */
export function statusFor(binding: ExampleBinding): number | undefined {
  switch (binding.status) {
    case undefined:
      return undefined;
    case "4XX":
      return 401;
    case "5XX":
      return 503;
    default:
      return Number(binding.status);
  }
}

/** The action a worked example names in its own context, if it has one. */
export function exampleAction(value: unknown): string | undefined {
  return isRecord(value) && isRecord(value.context) && typeof value.context.action === "string" ? value.context.action : undefined;
}
