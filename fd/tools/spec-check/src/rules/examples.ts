import type { ActionEntry, Json, JsonObject } from "@ondc-fd/fd-spec";
import { getAt, listActions, pointer } from "@ondc-fd/fd-spec";
import { describeErrors, SpecSchemaValidator } from "../schema-validator.ts";
import type { Finding, RuleDoc } from "../types.ts";
import { asStr, isObj, refOf, roleOf, safeDeref, walk } from "../util.ts";

export const EXAMPLE_RULES: RuleDoc[] = [
  { rule: "EX-01", category: "examples", checks: "Every example validates against the schema of every body it is attached to, and every schema-level `examples` value validates against its schema." },
  { rule: "EX-02", category: "examples", checks: "`context.action` is the action of the operation, callback or webhook the example is attached to (a SYNC response retains the request action)." },
  { rule: "EX-03", category: "examples", checks: "`context.version` is `info.version` without its pre-release label (Context.version)." },
  { rule: "EX-04", category: "examples", checks: "`fdEnvelope.mode` is the action's `x-fd-mode`." },
  { rule: "EX-05", category: "examples", checks: "`fdEnvelope.originatorRole` is the sender's role: the caller on a request, the callee on a SYNC response (INDEX answers as NETWORK_ADMIN)." },
  { rule: "EX-06", category: "examples", checks: "A request to a version-guarded action carries `correlation.applicationVersion` (Correlation.applicationVersion: mandatory)." },
  { rule: "EX-07", category: "examples", checks: "An issuer-emitted message carrying an application states `application.version`, and `correlation.applicationVersion` equals it." },
  { rule: "EX-08", category: "examples", checks: "A callback carries `fdEnvelope.inReplyTo`; a webhook does not (FdEnvelope.inReplyTo: absent on unsolicited webhooks)." },
  { rule: "EX-09", category: "examples", checks: "An acknowledgement carries no `fdEnvelope` (Ack)." },
  { rule: "EX-10", category: "examples", checks: "Every entry in `components.examples` is used somewhere." },
];

interface MediaSite {
  /** Pointer to the media type object. */
  at: string;
  schemaAt: string;
  role: "request" | "response";
  users: ActionEntry[];
  /** Status code, for a response. */
  status?: string;
}

const MEDIA = "application/json";

/** Finds every application/json media type object reachable from an action, with who uses it. */
function mediaSites(doc: JsonObject, actions: ActionEntry[]): MediaSite[] {
  const sites = new Map<string, MediaSite>();
  const addSite = (at: string, role: MediaSite["role"], user: ActionEntry, status?: string) => {
    const existing = sites.get(at);
    if (existing) {
      if (!existing.users.includes(user)) existing.users.push(user);
      return;
    }
    const site: MediaSite = { at, schemaAt: `${at}/schema`, role, users: [user] };
    if (status !== undefined) site.status = status;
    sites.set(at, site);
  };
  for (const a of actions) {
    // Request body
    const rb = a.op["requestBody"];
    const rbBase = refOf(rb) ? (refOf(rb) as string).slice(1) : `${a.at}/requestBody`;
    if (isObj(safeDeref(doc, rb)) && isObj(getAt(doc, `${rbBase}/content/${MEDIA.replace("/", "~1")}`))) {
      addSite(`${rbBase}/content/${MEDIA.replace("/", "~1")}`, "request", a);
    }
    // Responses
    const responses = a.op["responses"];
    if (isObj(responses)) {
      for (const [status, r] of Object.entries(responses)) {
        const base = refOf(r) ? (refOf(r) as string).slice(1) : `${a.at}/responses/${status}`;
        const media = `${base}/content/${MEDIA.replace("/", "~1")}`;
        if (isObj(getAt(doc, media))) addSite(media, "response", a, status);
      }
    }
  }
  return [...sites.values()];
}

function exampleValues(doc: JsonObject, media: JsonObject): { name: string; ref?: string; value: Json }[] {
  const out: { name: string; ref?: string; value: Json }[] = [];
  if (media["example"] !== undefined) out.push({ name: "example", value: media["example"] });
  const examples = media["examples"];
  if (isObj(examples)) {
    for (const [name, ex] of Object.entries(examples)) {
      const ref = refOf(ex);
      const resolved = safeDeref(doc, ex);
      if (isObj(resolved) && resolved["value"] !== undefined) {
        const item: { name: string; ref?: string; value: Json } = { name, value: resolved["value"] };
        if (ref !== undefined) item.ref = ref;
        out.push(item);
      }
    }
  }
  return out;
}

export function checkExamples(doc: JsonObject): Finding[] {
  const f: Finding[] = [];
  const add = (rule: string, at: string, message: string, severity: Finding["severity"] = "error") =>
    f.push({ rule, severity, category: "examples", at, message });
  const validator = new SpecSchemaValidator(doc);
  const actions = listActions(doc);
  const specVersion = (asStr(getAt(doc, "/info/version")) ?? "").replace(/-.*$/, "");
  const used = new Set<string>();

  for (const site of mediaSites(doc, actions)) {
    const media = getAt(doc, site.at);
    if (!isObj(media)) continue;
    for (const ex of exampleValues(doc, media)) {
      if (ex.ref) used.add(ex.ref);
      const where = ex.ref ?? `${site.at}/examples/${ex.name}`;
      const label = `${ex.ref ? ex.ref.replace("#/components/examples/", "") : ex.name} at ${site.users.map((u) => u.action).join("|")} ${site.role}${site.status ? " " + site.status : ""}`;

      let errors;
      try {
        errors = validator.validate(site.schemaAt, ex.value);
      } catch (e) {
        add("EX-01", where, `${label}: schema could not be compiled: ${(e as Error).message}`);
        continue;
      }
      if (errors.length > 0) add("EX-01", where, `${label}: ${describeErrors(errors)}`);

      const v = ex.value;
      if (!isObj(v) || !isObj(v["context"])) continue;
      const ctx = v["context"];
      const env = isObj(v["fdEnvelope"]) ? v["fdEnvelope"] : undefined;
      const isAck = isObj(v["message"]) && isObj((v["message"] as JsonObject)["ack"]);

      // EX-02 action
      const allowed = new Set(site.users.map((u) => u.action).filter((x): x is string => !!x));
      const action = asStr(ctx["action"]);
      const sharedAck = site.users.length > 1 && isAck; // Ack202/Nack/AckOnly are shared by every action
      if (!sharedAck && action !== undefined && !allowed.has(action)) {
        add("EX-02", where, `${label}: context.action is "${action}", expected ${[...allowed].join(" or ")}`);
      }
      const user = site.users.find((u) => u.action === action) ?? (site.users.length === 1 ? site.users[0] : undefined);

      // EX-03 version
      if (ctx["version"] !== undefined && ctx["version"] !== specVersion) {
        add("EX-03", where, `${label}: context.version is ${JSON.stringify(ctx["version"])}, expected "${specVersion}"`);
      }

      if (isAck) {
        if (env) add("EX-09", where, `${label}: an acknowledgement carries fdEnvelope`);
        continue;
      }
      if (!env || !user) continue;

      // EX-04 mode
      if (user.mode !== undefined && env["mode"] !== user.mode) {
        add("EX-04", where, `${label}: fdEnvelope.mode is ${JSON.stringify(env["mode"])}, the action's mode is ${user.mode}`);
      }
      // EX-05 originator role
      const expectedRole = roleOf(site.role === "request" ? user.caller : user.callee);
      if (expectedRole && env["originatorRole"] !== expectedRole) {
        add("EX-05", where, `${label}: originatorRole is ${JSON.stringify(env["originatorRole"])}, expected ${expectedRole}`);
      }
      const corr = isObj(env["correlation"]) ? env["correlation"] : {};
      // EX-06 version guard
      if (site.role === "request" && user.versionGuard === "application" && typeof corr["applicationVersion"] !== "number") {
        add("EX-06", where, `${label}: request to a version-guarded action has no correlation.applicationVersion`);
      }
      // EX-07 issuer-emitted application version
      const msg = isObj(v["message"]) ? v["message"] : undefined;
      const app = msg && isObj(msg["application"]) ? msg["application"] : undefined;
      if (app && env["originatorRole"] === "DEPOSIT_ISSUER") {
        if (typeof app["version"] !== "number") {
          add("EX-07", where, `${label}: issuer-emitted application has no version`);
        } else if (corr["applicationVersion"] !== app["version"]) {
          add("EX-07", where, `${label}: correlation.applicationVersion ${JSON.stringify(corr["applicationVersion"])} ≠ application.version ${app["version"]}`);
        }
      }
      // EX-08 reply linkage
      if (site.role === "request" && user.kind === "callback" && typeof env["inReplyTo"] !== "string") {
        add("EX-08", where, `${label}: callback has no fdEnvelope.inReplyTo`);
      }
      if (site.role === "request" && user.kind === "webhook" && env["inReplyTo"] !== undefined) {
        add("EX-08", where, `${label}: webhook carries fdEnvelope.inReplyTo`);
      }
    }
  }

  // Schema-level `examples` arrays.
  const schemaRoots: string[] = [pointer("components", "schemas")];
  for (const site of mediaSites(doc, actions)) schemaRoots.push(site.schemaAt);
  const seen = new Set<string>();
  for (const root of schemaRoots) {
    const rootNode = getAt(doc, root);
    walk(rootNode, (node, tokens) => {
      if (!isObj(node) || !Array.isArray(node["examples"])) return;
      // A property literally named "examples" sits under "properties"; that is a schema, not an examples array.
      const ptr = root + pointer(...tokens);
      if (seen.has(ptr)) return;
      seen.add(ptr);
      (node["examples"] as Json[]).forEach((value, i) => {
        let errors;
        try {
          errors = validator.validate(ptr, value);
        } catch (e) {
          add("EX-01", `${ptr}/examples/${i}`, `schema could not be compiled: ${(e as Error).message}`);
          return;
        }
        if (errors.length > 0) add("EX-01", `${ptr}/examples/${i}`, `schema example ${JSON.stringify(value).slice(0, 80)}: ${describeErrors(errors)}`);
      });
    });
  }

  // EX-10 unused component examples.
  for (const name of Object.keys(isObj(getAt(doc, "/components/examples")) ? (getAt(doc, "/components/examples") as JsonObject) : {})) {
    const ref = `#/components/examples/${name}`;
    if (!used.has(ref)) add("EX-10", ref, `example ${name} is not attached to any body`, "warning");
  }
  return f;
}
