import type { Json, JsonObject, LoadedSpec } from "@ondc-fd/fd-spec";
import { getAt, listActions, listRefs } from "@ondc-fd/fd-spec";
import { CATALOGUE_RULES, checkCatalogue } from "./rules/catalogue.ts";
import type { ErrorCodeSupplement } from "./rules/catalogue.ts";
import { checkExamples, EXAMPLE_RULES } from "./rules/examples.ts";
import { checkGateway, GATEWAY_RULES } from "./rules/gateway.ts";
import { checkStructure, STRUCTURE_RULES } from "./rules/structure.ts";
import type { Finding, RuleDoc } from "./types.ts";
import { asStr, isObj } from "./util.ts";

export const ALL_RULES: RuleDoc[] = [...STRUCTURE_RULES, ...EXAMPLE_RULES, ...CATALOGUE_RULES, ...GATEWAY_RULES];

export interface ActionRow {
  action: string;
  kind: string;
  method: string;
  address: string;
  mode: string;
  caller: string;
  callee: string;
  actionGroup: string;
  versionGuard: boolean;
  phase: string;
  requirements: string[];
  useCases: string[];
}

export interface CheckResult {
  spec: { path: string; sha256: string; title: string; version: string };
  counts: Record<string, number>;
  findings: Finding[];
  actions: ActionRow[];
  traceability: { requirements: string[]; useCases: string[]; proseOnlyRequirements: string[]; proseOnlyUseCases: string[] };
  rules: RuleDoc[];
}

const strings = (v: Json | undefined): string[] => (Array.isArray(v) ? v.map(String) : []);
const REQ_RE = /\b(?:FD-[A-Z]{3}-[0-9]{2}|DP-[0-9]+)\b/g;
const UC_RE = /\bUC-[0-9]{2}\b/g;

export function runChecks(spec: LoadedSpec, supplement?: { doc: JsonObject; path: string }): CheckResult {
  const doc: JsonObject = spec.doc;
  const sup: ErrorCodeSupplement | undefined = supplement ? { ...supplement, specSha256: spec.sha256 } : undefined;
  const findings = [...checkStructure(doc), ...checkExamples(doc), ...checkCatalogue(doc, sup), ...checkGateway(doc)];
  const actions = listActions(doc);
  const rows: ActionRow[] = actions.map((a) => ({
    action: a.action ?? "(none)",
    kind: a.kind,
    method: a.method.toUpperCase(),
    address: a.address,
    mode: a.mode ?? "",
    caller: a.caller ?? "",
    callee: a.callee ?? "",
    actionGroup: a.actionGroup ?? "",
    versionGuard: a.versionGuard === "application",
    phase: asStr(a.op["x-fd-phase"]) ?? "",
    requirements: strings(a.op["x-fd-requirements"]),
    useCases: strings(a.op["x-fd-use-cases"]),
  }));

  const attachedReq = new Set(rows.flatMap((r) => r.requirements));
  const attachedUc = new Set(rows.flatMap((r) => r.useCases));
  const text = JSON.stringify(doc);
  const allReq = new Set(text.match(REQ_RE) ?? []);
  const allUc = new Set(text.match(UC_RE) ?? []);

  const examples = getAt(doc, "/components/examples");
  const catalogue = getAt(doc, "/components/schemas/Error/x-fd-error-codes");
  const counts: Record<string, number> = {
    actions: rows.length,
    operations: rows.filter((r) => r.kind === "operation").length,
    callbacks: rows.filter((r) => r.kind === "callback").length,
    webhooks: rows.filter((r) => r.kind === "webhook").length,
    sync: rows.filter((r) => r.mode === "SYNC").length,
    async: rows.filter((r) => r.kind === "operation" && r.mode === "ASYNC_ACK_CALLBACK").length,
    get: rows.filter((r) => r.kind === "operation" && r.method === "GET").length,
    versionGuarded: rows.filter((r) => r.versionGuard).length,
    paths: isObj(doc["paths"]) ? Object.keys(doc["paths"]).length : 0,
    schemas: isObj(getAt(doc, "/components/schemas")) ? Object.keys(getAt(doc, "/components/schemas") as JsonObject).length : 0,
    examples: isObj(examples) ? Object.keys(examples).length : 0,
    errorCodes: isObj(catalogue) ? Object.keys(catalogue).length : 0,
    rejectionReasons: strings(getAt(doc, "/components/schemas/RejectionReason/enum")).length,
    refs: listRefs(doc).length,
    requirementIds: allReq.size,
    useCases: allUc.size,
    errors: findings.filter((x) => x.severity === "error").length,
    warnings: findings.filter((x) => x.severity === "warning").length,
    infos: findings.filter((x) => x.severity === "info").length,
  };
  const sort = (s: Set<string>) => [...s].sort();
  return {
    spec: {
      path: spec.path,
      sha256: spec.sha256,
      title: asStr(getAt(doc, "/info/title")) ?? "",
      version: asStr(getAt(doc, "/info/version")) ?? "",
    },
    counts,
    findings,
    actions: rows,
    traceability: {
      requirements: sort(attachedReq),
      useCases: sort(attachedUc),
      proseOnlyRequirements: sort(new Set([...allReq].filter((x) => !attachedReq.has(x)))),
      proseOnlyUseCases: sort(new Set([...allUc].filter((x) => !attachedUc.has(x)))),
    },
    rules: ALL_RULES,
  };
}
