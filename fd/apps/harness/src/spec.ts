/**
 * Reads the pinned FD spec directly: the YAML, its SHA-256 pin, every action (paths, callbacks
 * and webhooks, by their x-fd-* extensions) and its examples. Nothing here comes from the
 * workbench's generated files; the harness derives what it needs from the spec on its own.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

export const SPEC_PATH = new URL("../../../spec/ondc-fd-protocol.yaml", import.meta.url);
const PIN_PATH = new URL("../../../spec/ondc-fd-protocol.yaml.sha256", import.meta.url);

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Obj = { [k: string]: Json };

export interface Action {
  action: string;
  /** HTTP method, upper case. */
  method: string;
  /** Path template under the participant's base URI, e.g. `/applications/{applicationId}/confirm`; for a callback or webhook, `/<action>`. */
  path: string;
  mode: string;
  caller: string;
  callee: string;
  kind: "operation" | "callback" | "webhook";
  /** JSON pointer (into the spec) of the operation object. */
  pointer: string;
  /** The callback action an ASYNC operation answers with. */
  callback?: string;
  versionGuarded: boolean;
}

const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const escape = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");

export class Spec {
  readonly doc: Obj;
  readonly sha256: string;
  readonly actions = new Map<string, Action>();

  constructor(path: URL | string = SPEC_PATH, pin: URL | string = PIN_PATH) {
    const text = readFileSync(path, "utf8");
    this.sha256 = createHash("sha256").update(text, "utf8").digest("hex");
    const pinned = readFileSync(pin, "utf8").trim().split(/\s+/)[0];
    if (pinned !== this.sha256) throw new Error(`the spec does not match its pin: ${this.sha256} ≠ ${pinned}`);
    this.doc = parse(text) as Obj;
    this.index();
  }

  get version(): string {
    return String((this.doc["info"] as Obj)["version"]);
  }

  /** The value at a JSON pointer, following `$ref` at every step. */
  at(pointer: string): Json {
    let node: Json = this.doc;
    for (const raw of pointer.split("/").slice(1)) {
      node = this.deref(node);
      const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
      if (!isObj(node) && !Array.isArray(node)) throw new Error(`no ${pointer}`);
      node = (node as Record<string, Json>)[key] as Json;
      if (node === undefined) throw new Error(`no ${pointer}`);
    }
    return this.deref(node);
  }

  /** Follows a local `$ref` (repeatedly) to what it names. */
  deref(node: Json): Json {
    let n = node;
    for (let i = 0; isObj(n) && typeof n["$ref"] === "string" && i < 20; i++) n = this.at((n["$ref"] as string).slice(1));
    return n;
  }

  /** The pointer a node reached through `$ref`s resolves to (for handing to the validator). */
  resolvePointer(pointer: string): string {
    let p = pointer;
    for (let i = 0; i < 20; i++) {
      const node = this.rawAt(p);
      if (isObj(node) && typeof node["$ref"] === "string") p = (node["$ref"] as string).slice(1);
      else return p;
    }
    return p;
  }

  private rawAt(pointer: string): Json {
    let node: Json = this.doc;
    const parts = pointer.split("/").slice(1);
    for (let i = 0; i < parts.length; i++) {
      // Resolve references on the way down, but not on the last step.
      node = this.deref(node);
      const key = parts[i]!.replace(/~1/g, "/").replace(/~0/g, "~");
      node = (node as Record<string, Json>)[key] as Json;
      if (node === undefined) throw new Error(`no ${pointer}`);
    }
    return node;
  }

  private index(): void {
    const add = (op: Obj, method: string, path: string, kind: Action["kind"], pointer: string) => {
      const action = String(op["x-fd-action"]);
      let callback: string | undefined;
      if (isObj(op["callbacks"])) {
        for (const cb of Object.values(op["callbacks"] as Obj)) {
          for (const [expr, item] of Object.entries(cb as Obj)) {
            const post = (item as Obj)["post"] as Obj;
            callback = String(post["x-fd-action"]);
            add(post, "POST", `/${callback}`, "callback", `${pointer}/callbacks/${escape(callback)}/${escape(expr)}/post`);
          }
        }
      }
      this.actions.set(action, {
        action,
        method,
        path,
        mode: String(op["x-fd-mode"]),
        caller: String(op["x-fd-caller"]),
        callee: String(op["x-fd-callee"]),
        kind,
        pointer,
        ...(callback ? { callback } : {}),
        versionGuarded: op["x-fd-version-guard"] !== undefined,
      });
    };
    for (const [path, item] of Object.entries(this.doc["paths"] as Obj)) {
      for (const method of ["get", "post", "put", "patch", "delete"]) {
        const op = (item as Obj)[method];
        if (isObj(op) && op["x-fd-action"]) add(op, method.toUpperCase(), path, "operation", `/paths/${escape(path)}/${method}`);
      }
    }
    for (const [name, item] of Object.entries((this.doc["webhooks"] as Obj) ?? {})) {
      const op = (item as Obj)["post"];
      if (isObj(op)) add(op, "POST", `/${String(op["x-fd-action"])}`, "webhook", `/webhooks/${escape(name)}/post`);
    }
  }

  action(name: string): Action {
    const a = this.actions.get(name);
    if (!a) throw new Error(`the spec has no action ${name}`);
    return a;
  }

  /** Pointer of the JSON schema of an action's request body, or undefined for a GET. */
  requestSchema(name: string): string | undefined {
    const a = this.action(name);
    const op = this.at(a.pointer) as Obj;
    if (!op["requestBody"]) return undefined;
    const body = this.resolvePointer(`${a.pointer}/requestBody`);
    return this.resolvePointer(`${body}/content/application~1json/schema`);
  }

  /** Pointer of the JSON schema of an action's response for `status` (a SYNC answer is `200`). */
  responseSchema(name: string, status: string): string | undefined {
    const a = this.action(name);
    const responses = (this.at(a.pointer) as Obj)["responses"] as Obj;
    if (!responses || !(status in responses)) return undefined;
    const r = this.resolvePointer(`${a.pointer}/responses/${status}`);
    const content = (this.at(r) as Obj)["content"];
    if (!isObj(content) || !isObj(content["application/json"])) return undefined;
    return this.resolvePointer(`${r}/content/application~1json/schema`);
  }

  /** A named example of an action's request or response body (`example` values resolved). */
  example(name: string, where: "request" | { status: string }, exampleName: string): Obj {
    const a = this.action(name);
    const base = where === "request" ? `${this.resolvePointer(`${a.pointer}/requestBody`)}/content/application~1json` : `${this.resolvePointer(`${a.pointer}/responses/${where.status}`)}/content/application~1json`;
    const examples = (this.at(base) as Obj)["examples"] as Obj;
    const e = examples?.[exampleName];
    if (!e) throw new Error(`${name} has no example ${exampleName}`);
    return structuredClone((this.deref(e) as Obj)["value"]) as Obj;
  }
}
