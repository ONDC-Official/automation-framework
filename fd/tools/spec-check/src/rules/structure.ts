import type { ActionEntry, JsonObject } from "@ondc-fd/fd-spec";
import { getAt, listActions, unresolvedRefs } from "@ondc-fd/fd-spec";
import type { Finding, RuleDoc } from "../types.ts";
import { asStr, isObj, refOf, safeDeref, topLevelComposition } from "../util.ts";

export const STRUCTURE_RULES: RuleDoc[] = [
  { rule: "STR-01", category: "structure", checks: "`openapi` is 3.1.0 and `info.version` is set." },
  { rule: "REF-01", category: "references", checks: "Every `$ref` is local and resolves." },
  { rule: "ACT-01", category: "actions", checks: "Every operation, callback and webhook declares `x-fd-action`." },
  { rule: "ACT-02", category: "actions", checks: "Action names match `^[a-z][a-z0-9_]*$` (Context.action: lower case, underscores, never a dot)." },
  { rule: "ACT-03", category: "actions", checks: "Action names are unique across operations, callbacks and webhooks." },
  { rule: "ACT-04", category: "actions", checks: "Every operation, callback and webhook has a unique `operationId`." },
  { rule: "ACT-05", category: "actions", checks: "Every entry declares `x-fd-mode`, `x-fd-caller`, `x-fd-callee`; operations and webhooks also `x-fd-action-group` and `x-fd-phase`." },
  { rule: "ACT-06", category: "actions", checks: "`x-fd-action-group` is one of the declared `x-fd-action-groups`." },
  { rule: "MOD-01", category: "modes", checks: "Mode fits the kind: operation SYNC or ASYNC_ACK_CALLBACK, callback ASYNC_ACK_CALLBACK, webhook WEBHOOK (TransactionMode)." },
  { rule: "MOD-02", category: "modes", checks: "ASYNC operation: declares a callback, answers `202` with Ack202 and `200` with Nack. SYNC operation: declares no callback and answers `200`." },
  { rule: "MOD-03", category: "modes", checks: "Callback and webhook answer `200` with AckOnly." },
  { rule: "MOD-04", category: "modes", checks: "`x-fd-version-guard` is `application` and appears only on ASYNC operations." },
  { rule: "DIR-01", category: "direction", checks: "One direction per action: `on_*` is sent by the issuer to the investor app; any other action is sent by the investor app (FromIssuer / FromInvestorApp)." },
  { rule: "DIR-02", category: "direction", checks: "A request body is composed with FromIssuer for an `on_*` action and FromInvestorApp otherwise." },
  { rule: "DIR-03", category: "direction", checks: "A callback is addressed to `{$request.body#/context/bap_uri}/<its action>` and runs opposite to its operation." },
  { rule: "DIR-04", category: "direction", checks: "Callback name: informational map of operation action to callback action where it is not `on_<operation action>`." },
  { rule: "PTH-01", category: "paths", checks: "Every `{param}` in a path is a declared, required path parameter, and every declared path parameter appears in the path." },
  { rule: "PTH-02", category: "paths", checks: "A GET carries no request body (a GET read has no body and so no context)." },
];

const ACTION_RE = /^[a-z][a-z0-9_]*$/;
const MODES = new Set(["SYNC", "ASYNC_ACK_CALLBACK", "WEBHOOK"]);

const respRef = (op: JsonObject, code: string): string | undefined => {
  const responses = op["responses"];
  return isObj(responses) ? refOf(responses[code]) : undefined;
};

export function checkStructure(doc: JsonObject): Finding[] {
  const f: Finding[] = [];
  const add = (rule: string, category: Finding["category"], at: string, message: string, severity: Finding["severity"] = "error") =>
    f.push({ rule, severity, category, at, message });

  if (doc["openapi"] !== "3.1.0") add("STR-01", "structure", "/openapi", `openapi is ${JSON.stringify(doc["openapi"])}, expected "3.1.0"`);
  if (typeof getAt(doc, "/info/version") !== "string") add("STR-01", "structure", "/info/version", "info.version is missing");

  for (const u of unresolvedRefs(doc)) add("REF-01", "references", u.at, `${u.ref}: ${u.reason}`);

  const actions = listActions(doc);
  const groupsNode = getAt(doc, "/x-fd-action-groups/values");
  const groups = new Set(Array.isArray(groupsNode) ? groupsNode.map(String) : []);

  const byAction = new Map<string, ActionEntry[]>();
  const byOpId = new Map<string, ActionEntry[]>();
  for (const a of actions) {
    if (a.action === undefined) {
      add("ACT-01", "actions", a.at, `${a.kind} ${a.method.toUpperCase()} ${a.address} has no x-fd-action`);
    } else {
      if (!ACTION_RE.test(a.action)) add("ACT-02", "actions", a.at, `action "${a.action}" does not match ^[a-z][a-z0-9_]*$`);
      byAction.set(a.action, [...(byAction.get(a.action) ?? []), a]);
    }
    if (a.operationId === undefined) add("ACT-04", "actions", a.at, `${a.action ?? a.address} has no operationId`);
    else byOpId.set(a.operationId, [...(byOpId.get(a.operationId) ?? []), a]);

    const required = ["x-fd-mode", "x-fd-caller", "x-fd-callee", ...(a.kind === "callback" ? [] : ["x-fd-action-group", "x-fd-phase"])];
    for (const key of required) {
      if (typeof a.op[key] !== "string") add("ACT-05", "actions", a.at, `${a.action ?? a.address} is missing ${key}`);
    }
    if (a.actionGroup !== undefined && groups.size > 0 && !groups.has(a.actionGroup)) {
      add("ACT-06", "actions", a.at, `${a.action}: action group ${a.actionGroup} is not in x-fd-action-groups`);
    }

    // Modes
    const expectedModes = a.kind === "operation" ? ["SYNC", "ASYNC_ACK_CALLBACK"] : a.kind === "callback" ? ["ASYNC_ACK_CALLBACK"] : ["WEBHOOK"];
    if (a.mode === undefined || !MODES.has(a.mode) || !expectedModes.includes(a.mode)) {
      add("MOD-01", "modes", a.at, `${a.action}: ${a.kind} has mode ${a.mode ?? "(none)"}, expected ${expectedModes.join(" or ")}`);
    }
    if (a.kind === "operation") {
      const hasCallbacks = isObj(a.op["callbacks"]) && Object.keys(a.op["callbacks"]).length > 0;
      if (a.mode === "ASYNC_ACK_CALLBACK") {
        if (!hasCallbacks) add("MOD-02", "modes", a.at, `${a.action}: ASYNC operation declares no callback`);
        if (respRef(a.op, "202") !== "#/components/responses/Ack202") add("MOD-02", "modes", a.at, `${a.action}: ASYNC operation's 202 is not Ack202`);
        if (respRef(a.op, "200") !== "#/components/responses/Nack") add("MOD-02", "modes", a.at, `${a.action}: ASYNC operation's 200 is not Nack`);
      } else if (a.mode === "SYNC") {
        if (hasCallbacks) add("MOD-02", "modes", a.at, `${a.action}: SYNC operation declares a callback`);
        const r200 = getAt(a.op, "/responses/200");
        if (!isObj(r200) || !isObj(r200["content"])) add("MOD-02", "modes", a.at, `${a.action}: SYNC operation has no 200 body`);
      }
    } else if (respRef(a.op, "200") !== "#/components/responses/AckOnly") {
      add("MOD-03", "modes", a.at, `${a.action}: ${a.kind} does not answer 200 with AckOnly`);
    }
    if (a.versionGuard !== undefined && (a.versionGuard !== "application" || a.kind !== "operation" || a.mode !== "ASYNC_ACK_CALLBACK")) {
      add("MOD-04", "modes", a.at, `${a.action}: x-fd-version-guard "${a.versionGuard}" on a ${a.kind} with mode ${a.mode}`);
    }

    // Direction
    if (a.action !== undefined) {
      const isOn = a.action.startsWith("on_");
      const caller = a.caller ?? "";
      const callee = a.callee ?? "";
      if (isOn) {
        if (!caller.includes("DEPOSIT_ISSUER") || !callee.includes("INVESTOR_APP")) {
          add("DIR-01", "direction", a.at, `${a.action}: an on_* action must go issuer → investor app, but is ${caller} → ${callee}`);
        }
      } else if (!caller.includes("INVESTOR_APP")) {
        add("DIR-01", "direction", a.at, `${a.action}: a non-on_ action must be sent by the investor app, but the caller is ${caller}`);
      }
      const body = safeDeref(doc, a.op["requestBody"]);
      if (isObj(body)) {
        const schema = getAt(body, "/content/application~1json/schema");
        const parts = topLevelComposition(doc, schema);
        const want = isOn ? "FromIssuer" : "FromInvestorApp";
        const wrong = isOn ? "FromInvestorApp" : "FromIssuer";
        if (parts.has(wrong) || !parts.has(want)) {
          add("DIR-02", "direction", a.at, `${a.action}: request body should be composed with ${want}; found [${[...parts].join(", ") || "none"}]`);
        }
      }
    }

    // Paths
    if (a.kind === "operation") {
      const inPath = new Set([...a.address.matchAll(/\{([^}]+)\}/g)].map((m) => m[1] ?? ""));
      const declared = new Map<string, boolean>();
      for (const p of a.parameters) {
        const param = safeDeref(doc, p);
        if (isObj(param) && param["in"] === "path") declared.set(String(param["name"]), param["required"] === true);
      }
      for (const name of inPath) {
        if (!declared.has(name)) add("PTH-01", "paths", a.at, `${a.action}: path parameter {${name}} is not declared`);
        else if (!declared.get(name)) add("PTH-01", "paths", a.at, `${a.action}: path parameter {${name}} is not required`);
      }
      for (const name of declared.keys()) {
        if (!inPath.has(name)) add("PTH-01", "paths", a.at, `${a.action}: declares path parameter ${name}, which is not in ${a.address}`);
      }
      if (a.method === "get" && a.op["requestBody"] !== undefined) add("PTH-02", "paths", a.at, `${a.action}: GET declares a request body`);
    }
  }

  for (const [name, list] of byAction) {
    if (list.length > 1) add("ACT-03", "actions", list[1]!.at, `action "${name}" is declared ${list.length} times: ${list.map((x) => x.at).join(", ")}`);
  }
  for (const [name, list] of byOpId) {
    if (list.length > 1) add("ACT-04", "actions", list[1]!.at, `operationId "${name}" is declared ${list.length} times`);
  }

  // Callbacks: address and reversed direction.
  const ops = new Map(actions.filter((a) => a.kind === "operation" && a.action).map((a) => [a.action!, a]));
  for (const cb of actions.filter((a) => a.kind === "callback")) {
    const parent = cb.parentAction ? ops.get(cb.parentAction) : undefined;
    const expectedAddress = `{$request.body#/context/bap_uri}/${cb.action}`;
    if (cb.address !== expectedAddress) add("DIR-03", "direction", cb.at, `${cb.action}: callback address is ${cb.address}, expected ${expectedAddress}`);
    if (cb.callbackName !== cb.action) add("DIR-03", "direction", cb.at, `callback key "${cb.callbackName}" differs from its action "${cb.action}"`);
    if (parent && (parent.caller !== cb.callee || parent.callee !== cb.caller)) {
      add("DIR-03", "direction", cb.at, `${cb.action}: runs ${cb.caller} → ${cb.callee}, but its operation runs ${parent.caller} → ${parent.callee}`);
    }
    if (parent?.action && cb.action !== `on_${parent.action}`) {
      add("DIR-04", "direction", cb.at, `${parent.action} is answered by ${cb.action}, not on_${parent.action}`, "info");
    }
  }
  return f;
}
