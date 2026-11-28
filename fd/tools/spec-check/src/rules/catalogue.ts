import type { Json, JsonObject } from "@ondc-fd/fd-spec";
import { getAt, pointer } from "@ondc-fd/fd-spec";
import { describeErrors, SpecSchemaValidator } from "../schema-validator.ts";
import type { Finding, RuleDoc } from "../types.ts";
import { isObj, walk } from "../util.ts";

export const CATALOGUE_RULES: RuleDoc[] = [
  { rule: "CAT-01", category: "catalogue", checks: "Each `x-fd-error-codes` entry: code matches `^FD-[A-Z]+-[0-9]{4}$`, its middle segment is its class, the class is an ErrorClass, the reason a RejectionReason, `retryable` a boolean." },
  { rule: "CAT-02", category: "catalogue", checks: "Each catalogue entry, written out as an Error, satisfies the Error schema's own conditional rules (class and retryability per reason)." },
  { rule: "CAT-03", category: "catalogue", checks: "Every FD error code used in an example is in the catalogue, with the same class and reason." },
  { rule: "CAT-04", category: "catalogue", checks: "Every RejectionReason has a catalogue code, so an implementation knows which `code` to send with it." },
  { rule: "CAT-05", category: "catalogue", checks: "A reason is not catalogued under two codes in a way that makes the code ambiguous for one class." },
  { rule: "SUP-01", category: "catalogue", checks: "The workbench error-code supplement names the pinned spec's SHA-256, so it is re-reviewed whenever the spec changes." },
  { rule: "SUP-02", category: "catalogue", checks: "Each supplement entry meets CAT-01 and CAT-02, and carries a `meaning`." },
  { rule: "SUP-03", category: "catalogue", checks: "A supplement reason code is in its class's 90xx range, does not clash with a spec code, and is for a reason the spec leaves uncatalogued." },
  { rule: "SUP-04", category: "catalogue", checks: "The supplement codes each reason at most once." },
  { rule: "SUP-05", category: "catalogue", checks: "Each transport code (no RejectionReason) is in its class's 91xx range, has a unique UPPER_SNAKE `name` that is not a RejectionReason, carries no `reason`, clashes with no other code, and satisfies the Error schema." },
  { rule: "ENM-01", category: "enums", checks: "`x-fd-active-values` and `x-fd-reserved-values` are disjoint, lie inside the enum and together cover it." },
  { rule: "ENM-02", category: "enums", checks: "`x-fd-value-scope` keys are active values and its roles are PartyRole values." },
];

const CODE_RE = /^FD-([A-Z]+)-([0-9]{4})$/;

/** The workbench's own error codes for reasons the spec leaves uncatalogued. Not part of the spec. */
export interface ErrorCodeSupplement {
  doc: JsonObject;
  /** SHA-256 of the spec the checker is running against. */
  specSha256: string;
  path: string;
}

type Add = (rule: string, category: Finding["category"], at: string, message: string, severity?: Finding["severity"]) => void;

/** CAT-01 and CAT-02 for one entry, under the given rule names. */
function checkEntry(
  code: string,
  raw: Json | undefined,
  at: string,
  ctx: { classes: Set<string>; reasons: Set<string>; validator: SpecSchemaValidator; add: Add; shapeRule: string; schemaRule: string },
): { cls: string; reason: string } | undefined {
  const { classes, reasons, validator, add, shapeRule, schemaRule } = ctx;
  if (!isObj(raw)) {
    add(shapeRule, "catalogue", at, `${code} is not an object`);
    return undefined;
  }
  const m = CODE_RE.exec(code);
  const cls = String(raw["class"]);
  const reason = String(raw["reason"]);
  if (!m) add(shapeRule, "catalogue", at, `${code} does not match ^FD-[A-Z]+-[0-9]{4}$`);
  else if (m[1] !== cls) add(shapeRule, "catalogue", at, `${code} is in the ${m[1]} range but its class is ${cls}`);
  if (!classes.has(cls)) add(shapeRule, "catalogue", at, `${code}: class ${cls} is not an ErrorClass`);
  if (!reasons.has(reason)) add(shapeRule, "catalogue", at, `${code}: reason ${reason} is not a RejectionReason`);
  if (typeof raw["retryable"] !== "boolean") add(shapeRule, "catalogue", at, `${code}: retryable is not a boolean`);

  const asError: JsonObject = {
    code,
    class: cls,
    reason,
    message: "catalogue entry",
    obligedParty: "N-01 INVESTOR_APP",
    retryable: raw["retryable"] ?? false,
    fieldPath: "/message",
  };
  if (raw["retryable"] === true) asError["retryAfter"] = "PT30S";
  const errors = validator.validate("/components/schemas/Error", asError);
  if (errors.length > 0) add(schemaRule, "catalogue", at, `${code} breaks the Error schema's rules: ${describeErrors(errors)}`);
  return { cls, reason };
}

export function checkCatalogue(doc: JsonObject, supplement?: ErrorCodeSupplement): Finding[] {
  const f: Finding[] = [];
  const add: Add = (rule, category, at, message, severity = "error") => f.push({ rule, severity, category, at, message });

  const classes = new Set(((getAt(doc, "/components/schemas/ErrorClass/enum") as Json[]) ?? []).map(String));
  const reasons = new Set(((getAt(doc, "/components/schemas/RejectionReason/enum") as Json[]) ?? []).map(String));
  const catalogueAt = "/components/schemas/Error/x-fd-error-codes";
  const catalogue = getAt(doc, catalogueAt);
  const entries = isObj(catalogue) ? Object.entries(catalogue) : [];
  if (entries.length === 0) add("CAT-01", "catalogue", catalogueAt, "no error catalogue found");

  const validator = new SpecSchemaValidator(doc);
  const reasonCodes = new Map<string, string[]>();
  for (const [code, raw] of entries) {
    const r = checkEntry(code, raw, `${catalogueAt}/${code}`, { classes, reasons, validator, add, shapeRule: "CAT-01", schemaRule: "CAT-02" });
    if (r) reasonCodes.set(r.reason, [...(reasonCodes.get(r.reason) ?? []), code]);
  }

  for (const [reason, codes] of reasonCodes) {
    if (codes.length > 1) {
      const byClass = new Map<string, string[]>();
      for (const c of codes) {
        const cls = CODE_RE.exec(c)?.[1] ?? "?";
        byClass.set(cls, [...(byClass.get(cls) ?? []), c]);
      }
      for (const [cls, list] of byClass) {
        if (list.length > 1) add("CAT-05", "catalogue", catalogueAt, `reason ${reason} has ${list.length} ${cls} codes: ${list.join(", ")}`);
      }
      if (byClass.size > 1) {
        add("CAT-05", "catalogue", catalogueAt, `reason ${reason} is catalogued under several classes: ${codes.join(", ")} (allowed, but the sender must pick by meaning)`, "info");
      }
    }
  }
  const uncatalogued = [...reasons].filter((r) => !reasonCodes.has(r));

  // The workbench supplement.
  const supplied = new Map<string, string>(); // reason → supplement code
  if (supplement) {
    const s = supplement.doc;
    const sAt = supplement.path;
    if (s["appliesToSpecSha256"] !== supplement.specSha256) {
      add("SUP-01", "catalogue", sAt, `supplement applies to spec ${String(s["appliesToSpecSha256"])}, but the pinned spec is ${supplement.specSha256}; review it against the new spec and update the hash`);
    }
    const codes = s["codes"];
    if (!isObj(codes)) add("SUP-02", "catalogue", sAt, "supplement has no `codes` mapping");
    for (const [code, raw] of Object.entries(isObj(codes) ? codes : {})) {
      const at = `${sAt}#/codes/${code}`;
      const r = checkEntry(code, raw, at, { classes, reasons, validator, add, shapeRule: "SUP-02", schemaRule: "SUP-02" });
      if (!r) continue;
      if (isObj(raw) && (typeof raw["meaning"] !== "string" || raw["meaning"].trim() === "")) add("SUP-02", "catalogue", at, `${code} has no meaning`);
      const number = CODE_RE.exec(code)?.[2];
      if (number !== undefined && !number.startsWith("90")) add("SUP-03", "catalogue", at, `${code} is outside the 90xx range kept for workbench reason codes`);
      if (isObj(catalogue) && catalogue[code] !== undefined) add("SUP-03", "catalogue", at, `${code} clashes with a code in the spec's catalogue`);
      if (reasonCodes.has(r.reason)) {
        add("SUP-03", "catalogue", at, `${code}: the spec already catalogues ${r.reason} as ${reasonCodes.get(r.reason)!.join(", ")}; delete this entry`);
      }
      if (supplied.has(r.reason)) add("SUP-04", "catalogue", at, `${r.reason} is coded twice in the supplement: ${supplied.get(r.reason)} and ${code}`);
      else supplied.set(r.reason, code);
    }

    // Transport codes: no RejectionReason, a `name` instead. 91xx.
    const transport = s["transportCodes"];
    if (transport !== undefined && !isObj(transport)) add("SUP-05", "catalogue", sAt, "`transportCodes` is not a mapping");
    const names = new Map<string, string>();
    for (const [code, raw] of Object.entries(isObj(transport) ? transport : {})) {
      const at = `${sAt}#/transportCodes/${code}`;
      if (!isObj(raw)) {
        add("SUP-05", "catalogue", at, `${code} is not an object`);
        continue;
      }
      const m = CODE_RE.exec(code);
      const cls = String(raw["class"]);
      const name = String(raw["name"]);
      if (!m) add("SUP-05", "catalogue", at, `${code} does not match ^FD-[A-Z]+-[0-9]{4}$`);
      else {
        if (m[1] !== cls) add("SUP-05", "catalogue", at, `${code} is in the ${m[1]} range but its class is ${cls}`);
        if (!m[2]!.startsWith("91")) add("SUP-05", "catalogue", at, `${code} is outside the 91xx range kept for transport codes`);
      }
      if (!classes.has(cls)) add("SUP-05", "catalogue", at, `${code}: class ${cls} is not an ErrorClass`);
      if (raw["reason"] !== undefined) add("SUP-05", "catalogue", at, `${code}: a transport code carries no reason; put a reasoned code under \`codes\``);
      if (!/^[A-Z][A-Z0-9_]*$/.test(name)) add("SUP-05", "catalogue", at, `${code}: name ${name} is not UPPER_SNAKE_CASE`);
      if (reasons.has(name)) add("SUP-05", "catalogue", at, `${code}: name ${name} is a RejectionReason; code it under \`codes\` with that reason`);
      if (names.has(name)) add("SUP-05", "catalogue", at, `${code}: name ${name} is also used by ${names.get(name)}`);
      else names.set(name, code);
      if (typeof raw["retryable"] !== "boolean") add("SUP-05", "catalogue", at, `${code}: retryable is not a boolean`);
      if (typeof raw["meaning"] !== "string" || raw["meaning"].trim() === "") add("SUP-05", "catalogue", at, `${code} has no meaning`);
      if ((isObj(catalogue) && catalogue[code] !== undefined) || (isObj(codes) && codes[code] !== undefined)) {
        add("SUP-05", "catalogue", at, `${code} clashes with another code`);
      }
      const asError: JsonObject = { code, class: cls, message: name, obligedParty: "N-01 INVESTOR_APP", retryable: raw["retryable"] ?? false };
      if (raw["retryable"] === true) asError["retryAfter"] = "PT30S";
      const errors = validator.validate("/components/schemas/Error", asError);
      if (errors.length > 0) add("SUP-05", "catalogue", at, `${code} breaks the Error schema's rules: ${describeErrors(errors)}`);
    }
  }
  const missing = uncatalogued.filter((r) => !supplied.has(r));
  if (missing.length > 0) {
    add(
      "CAT-04",
      "catalogue",
      "/components/schemas/RejectionReason",
      `${missing.length} of ${reasons.size} RejectionReasons have no code, in the spec or the workbench supplement: ${missing.join(", ")}`,
      "warning",
    );
  }
  if (uncatalogued.length > 0 && missing.length === 0) {
    add(
      "CAT-04",
      "catalogue",
      "/components/schemas/RejectionReason",
      `${uncatalogued.length} of ${reasons.size} RejectionReasons have no code in the spec and are covered by provisional workbench codes (spec/supplements/error-codes.yaml): ${uncatalogued.map((r) => `${r} → ${supplied.get(r)}`).join(", ")}. Raise with the FD working group.`,
      "info",
    );
  }

  // CAT-03: codes used in examples.
  const examples = getAt(doc, "/components/examples");
  walk(examples, (node, tokens) => {
    if (!isObj(node) || typeof node["code"] !== "string" || !String(node["code"]).startsWith("FD-")) return;
    const code = String(node["code"]);
    const at = "/components/examples" + pointer(...tokens);
    const entry = isObj(catalogue) ? catalogue[code] : undefined;
    if (!isObj(entry)) {
      add("CAT-03", "catalogue", at, `example uses ${code}, which is not in the catalogue`);
      return;
    }
    if (node["class"] !== entry["class"]) add("CAT-03", "catalogue", at, `example gives ${code} class ${String(node["class"])}, catalogue says ${String(entry["class"])}`);
    if (node["reason"] !== undefined && node["reason"] !== entry["reason"]) {
      add("CAT-03", "catalogue", at, `example gives ${code} reason ${String(node["reason"])}, catalogue says ${String(entry["reason"])}`);
    }
  });
  // Inline examples under components.responses use codes too.
  walk(getAt(doc, "/components/responses"), (node, tokens) => {
    if (!isObj(node) || typeof node["code"] !== "string" || !String(node["code"]).startsWith("FD-")) return;
    const code = String(node["code"]);
    if (!(isObj(catalogue) && isObj(catalogue[code]))) {
      add("CAT-03", "catalogue", "/components/responses" + pointer(...tokens), `example uses ${code}, which is not in the catalogue`);
    }
  });

  // Enums
  const partyRoles = new Set(((getAt(doc, "/components/schemas/PartyRole/enum") as Json[]) ?? []).map(String));
  walk(doc, (node, tokens) => {
    if (!isObj(node) || !Array.isArray(node["enum"])) return;
    const active = node["x-fd-active-values"];
    const reserved = node["x-fd-reserved-values"];
    if (!Array.isArray(active) && !Array.isArray(reserved)) return;
    const at = pointer(...tokens);
    const all = new Set(node["enum"].map(String));
    const a = new Set(Array.isArray(active) ? active.map(String) : []);
    const r = new Set(Array.isArray(reserved) ? reserved.map(String) : []);
    for (const x of [...a, ...r]) if (!all.has(x)) add("ENM-01", "enums", at, `${x} is declared active/reserved but is not in the enum`);
    for (const x of a) if (r.has(x)) add("ENM-01", "enums", at, `${x} is both active and reserved`);
    for (const x of all) if (!a.has(x) && !r.has(x)) add("ENM-01", "enums", at, `${x} is in the enum but neither active nor reserved`);
    const scope = node["x-fd-value-scope"];
    if (isObj(scope)) {
      for (const [value, roles] of Object.entries(scope)) {
        if (!a.has(value)) add("ENM-02", "enums", at, `value-scope names ${value}, which is not an active value`);
        for (const role of Array.isArray(roles) ? roles.map(String) : []) {
          if (!partyRoles.has(role)) add("ENM-02", "enums", at, `value-scope for ${value} names ${role}, which is not a PartyRole`);
        }
      }
    }
  });
  return f;
}
