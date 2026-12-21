import { NOMINATION_AUTH_METHODS } from "./fixtures.js";
/**
 * The capability declaration a participant gives for a session, and its checks.
 *
 * Only the fields that shape flows are read, in the spec's names: `participant` holds the role,
 * the declared action groups and `ParticipantCapabilities`; `schemes` (an issuer's) are `Scheme`
 * objects. Every check is recorded, passed or not, so a UI can show the whole list.
 *
 * FD 0.1.4 changes from the standalone checks: `SchemeCapabilities.nomination` is required
 * (`maxNominees` 1–4, at least one mode), and `partialWithdrawal.allowed` must agree with
 * PARTIAL_WITHDRAWAL in the scheme's servicing actions.
 */
import { isRecord } from "../json.js";
import type { SpecDocument } from "../spec.js";
import { ACTION_GROUPS, NOMINATION_MODES, businessDays, isTimestamp, strings } from "./vocab.js";
import type { FlowgenRole } from "./types.js";

export interface FdDeclaration {
  participant: {
    role: FlowgenRole | string;
    subscriberId?: string;
    actionGroups: string[];
    capabilities?: Record<string, unknown>;
  };
  /** An issuer's schemes; an investor app declares none. */
  schemes?: Record<string, unknown>[];
}

/** A check's outcome; `na` when the declaration gives it nothing to check (shown, not counted). */
export type CheckStatus = "ok" | "error" | "warning" | "na";

/** One check, recorded whatever its outcome, for the full list a UI shows. */
export interface DeclarationCheck {
  /** `Participant` or `Scheme <id>`. */
  scope: string;
  /** The rule checked, in words. */
  name: string;
  status: CheckStatus;
  /** Why it failed, or why it doesn't apply; empty when ok. */
  message: string;
}

/** A failed check: an error blocks generation (participant) or leaves out a scheme; a warning only informs. */
export interface DeclarationFinding {
  level: "error" | "warning";
  scope: string;
  message: string;
}

export interface DeclarationReport {
  /** No finding is an error. */
  ok: boolean;
  findings: DeclarationFinding[];
  checks: DeclarationCheck[];
}

const recs = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const rec = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});

/**
 * Checks a declaration against the spec. Never throws on a malformed one: missing or mistyped
 * fields read as empty, so the failures show up as findings.
 */
export function validateDeclaration(input: unknown, spec: SpecDocument, reserved: Set<string>): DeclarationReport {
  const findings: DeclarationFinding[] = [];
  const checks: DeclarationCheck[] = [];
  // Records a check; on failure also a finding at `level`. Returns whether it passed, so a check
  // can guard the ones that only make sense after it.
  const chk = (scope: string, name: string, ok: boolean, message: string, level: "error" | "warning" = "error"): boolean => {
    checks.push({ scope, name, status: ok ? "ok" : level, message: ok ? "" : message });
    if (!ok) findings.push({ level, scope, message });
    return ok;
  };
  const na = (scope: string, name: string, why: string): void => {
    checks.push({ scope, name, status: "na", message: why });
  };
  // A declared list without the values reserved in this release.
  const active = (v: unknown): string[] => strings(v).filter((x) => !reserved.has(x));
  // Reserved values are left out with a warning, not refused: the declaration stays usable.
  const resv = (scope: string, vals: unknown, what: string, field: string): void => {
    const r = strings(vals).filter((v) => reserved.has(v));
    checks.push({ scope, name: `${field}: no value reserved in this release`, status: r.length ? "warning" : "ok", message: r.length ? `${r.join(", ")} left out` : "" });
    for (const v of r) findings.push({ level: "warning", scope, message: `${what} ${v} is reserved in this release; left out` });
  };

  const D = rec(input);
  const P = rec(D.participant);
  const C = rec(P.capabilities);
  const iss = P.role === "DEPOSIT_ISSUER";
  const G = new Set(strings(P.actionGroups));
  const schemes = recs(D.schemes);
  const PS = "Participant";
  const schemas = rec(rec(spec.components).schemas);

  chk(PS, "role is INVESTOR_APP or DEPOSIT_ISSUER", P.role === "INVESTOR_APP" || P.role === "DEPOSIT_ISSUER", "role must be INVESTOR_APP or DEPOSIT_ISSUER");
  chk(PS, "actionGroups: at least one declared", G.size > 0, "declare at least one action group");
  const unknown = [...G].filter((g) => !(ACTION_GROUPS as readonly string[]).includes(g));
  checks.push({ scope: PS, name: "actionGroups: every value is in the spec", status: unknown.length ? "error" : "ok", message: unknown.join(", ") });
  for (const g of unknown) findings.push({ level: "error", scope: PS, message: `unknown action group ${g}` });

  // An investor app declares its KYC and payment lists at participant level; an issuer per scheme.
  if (!iss) {
    if (G.has("BOOKING")) {
      chk(PS, "Booking declared → at least one KYC method", active(C.kycMethodsAccepted).length > 0, "Booking declared but no KYC method");
      chk(PS, "Booking declared → at least one payment mode", strings(C.paymentModesAccepted).length > 0, "Booking declared but no payment mode");
    } else {
      na(PS, "Booking declared → at least one KYC method", "Booking not declared");
      na(PS, "Booking declared → at least one payment mode", "Booking not declared");
    }
    resv(PS, C.kycMethodsAccepted, "KYC method", "kycMethodsAccepted");
    resv(PS, C.servicingActionsSupported, "servicing action", "servicingActionsSupported");
    if (schemes.length) chk(PS, "an investor app declares no schemes", false, "schemes are an issuer's; ignored for an investor app", "warning");
  }
  if (strings(C.servicingActionsSupported).length)
    chk(PS, "servicing actions only with Servicing declared", G.has("SERVICING"), "servicing actions listed but Servicing isn't declared; ignored", "warning");
  else na(PS, "servicing actions only with Servicing declared", "no servicing actions listed");

  const sla = recs(C.slaCommitments);
  if (!sla.length) na(PS, "slaCommitments: each has obligation and a well-formed window", "none declared");
  sla.forEach((x, i) => {
    const n = `slaCommitments[${i}]`;
    const w = typeof x.window === "string" ? x.window : "";
    const both = chk(PS, `${n}: has obligation and window`, !!x.obligation && !!w, `${n} needs obligation and window`);
    if (both)
      chk(
        PS,
        `${n}: window is ISO 8601 or business days`,
        // ISO 8601 duration, `PnBD`, or free text that says business days.
        /^P(\d+[YMWD])*(T(\d+[HMS])+)?$/.test(w) || /^P\d+BD$/.test(w) || /business.?day/i.test(w),
        `SLA window "${w}" is neither an ISO 8601 duration nor a business-day expression`,
        "warning",
      );
  });

  const fcs = recs(C.fieldConstraints);
  if (!fcs.length) na(PS, "fieldConstraints: field exists in the spec, limits are valid", "none declared");
  fcs.forEach((x, i) => {
    const sc = `fieldConstraints[${i}]`;
    const field = typeof x.field === "string" ? x.field : "";
    // Only a well-formed name is looked up in the spec.
    const form = chk(PS, `${sc}: field is written Schema.property`, /^[A-Z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/.test(field), `${sc}: field must be Schema.property, e.g. Address.line1`);
    if (form) {
      const [sn = "", pn = ""] = field.split(".");
      const S = schemas[sn];
      if (chk(PS, `${sc}: schema ${sn} is in the spec`, isRecord(S), `${sc}: schema ${sn} isn't in the spec`))
        chk(PS, `${sc}: ${field} is a property in the spec`, isRecord(rec(rec(S).properties)[pn]), `${sc}: ${field} isn't a property in the spec`);
    }
    chk(PS, `${sc}: has maxLength, minLength, pattern or enumSubset`, ["maxLength", "minLength", "pattern", "enumSubset"].some((k) => x[k] != null), `${sc}: needs maxLength, minLength, pattern or enumSubset`);
    if (typeof x.minLength === "number" && typeof x.maxLength === "number")
      chk(PS, `${sc}: minLength ≤ maxLength`, x.minLength <= x.maxLength, `${sc}: minLength is above maxLength`);
    if (typeof x.pattern === "string") {
      let ok = true;
      try {
        new RegExp(x.pattern);
      } catch {
        ok = false;
      }
      chk(PS, `${sc}: pattern is a valid regular expression`, ok, `${sc}: pattern isn't a valid regular expression`);
    }
  });

  if (iss) {
    const ids = new Set<string>();
    if (G.has("BOOKING")) chk(PS, "Booking declared → at least one scheme", schemes.length > 0, "Booking declared but no scheme");
    else na(PS, "Booking declared → at least one scheme", "Booking not declared");
    if (G.has("BOOKING") && schemes.length)
      chk(
        PS,
        "ISSUER_HOSTED accepted on at least one scheme (the only KYC method an issuer must support)",
        schemes.some((s) => strings(rec(s.capabilities).kycMethodsAccepted).includes("ISSUER_HOSTED")),
        "no scheme accepts ISSUER_HOSTED, the only KYC method an issuer must support",
      );
    else na(PS, "ISSUER_HOSTED accepted on at least one scheme", "Booking not declared or no scheme");

    for (const s of schemes) {
      const c = rec(s.capabilities);
      // The id is the scope of every finding below; generate.ts leaves out a scheme by it.
      const id = typeof s.schemeId === "string" && s.schemeId ? s.schemeId : "(no id)";
      const sc = `Scheme ${id}`;
      const svc = strings(c.servicingActionsSupported);
      chk(sc, "schemeId is present", typeof s.schemeId === "string" && s.schemeId !== "", "schemeId is required");
      chk(sc, "schemeId is unique", !ids.has(id), "duplicate schemeId");
      ids.add(id);
      if (G.has("BOOKING")) {
        chk(sc, "kycMethodsAccepted: at least one", active(c.kycMethodsAccepted).length > 0, "Booking needs at least one KYC method");
        chk(sc, "paymentModesAccepted: at least one", strings(c.paymentModesAccepted).length > 0, "Booking needs at least one payment mode");
        chk(sc, "payoutFrequencies: at least one", strings(s.payoutFrequencies).length > 0, "needs at least one payout frequency");
        chk(sc, "maturityOptionsSupported: at least one", strings(s.maturityOptionsSupported).length > 0, "needs at least one maturity option");
      } else na(sc, "Booking lists (KYC, payment, payout, maturity) are filled", "Booking not declared");

      // FD 0.1.4: nomination is required on every scheme.
      const nom = c.nomination;
      if (chk(sc, "nomination is declared (required in 0.1.4)", isRecord(nom), "capabilities.nomination is required: maxNominees, modesSupported, authenticationMethodsAccepted")) {
        const n = rec(nom);
        const max = n.maxNominees;
        chk(sc, "nomination.maxNominees is 1 to 4", typeof max === "number" && Number.isInteger(max) && max >= 1 && max <= 4, "nomination.maxNominees must be an integer from 1 to 4");
        const modes = strings(n.modesSupported);
        chk(sc, "nomination.modesSupported: at least one", modes.length > 0, "nomination.modesSupported needs at least one mode");
        const badModes = modes.filter((m) => !(NOMINATION_MODES as readonly string[]).includes(m));
        chk(sc, "nomination.modesSupported: every value is in the spec", badModes.length === 0, `unknown nomination mode ${badModes.join(", ")}`);
        chk(sc, "nomination.authenticationMethodsAccepted: at least one", strings(n.authenticationMethodsAccepted).length > 0, "nomination.authenticationMethodsAccepted needs at least one method", "warning");
        const badAuth = strings(n.authenticationMethodsAccepted).filter((m) => !(NOMINATION_AUTH_METHODS as readonly string[]).includes(m));
        chk(sc, "nomination.authenticationMethodsAccepted: every value is in the spec", badAuth.length === 0, `unknown authentication method ${badAuth.join(", ")}`, "warning");
      }

      chk(sc, "vkycSequencing is set", typeof c.vkycSequencing === "string", "vkycSequencing is required");
      if (typeof c.vkycSequencing === "string" && c.vkycSequencing !== "NOT_REQUIRED") {
        const vw = typeof c.vkycWindow === "string" ? c.vkycWindow : "";
        chk(sc, "vkycWindow is published (video KYC is required)", !!vw, "vkycWindow is not declared: the guide says an undisclosed window is unenforceable", "warning");
        if (vw) {
          const d = businessDays(vw);
          if (chk(sc, "vkycWindow is an ISO 8601 duration or business days", !!d, `vkycWindow "${vw}" is neither an ISO 8601 duration nor a business-day expression (e.g. P2BD)`, "warning") && d)
            chk(
              sc,
              "vkycWindow is at most 2 business days",
              d.n <= 2,
              d.calendar ? `vkycWindow ${vw} is in calendar time and longer than 2 days; the guide caps it at 2 business days` : `vkycWindow ${vw} is longer than the 2 business days the guide allows`,
              // A calendar window can't be compared to business days exactly, so it only warns.
              d.calendar ? "warning" : "error",
            );
        }
      } else na(sc, "vkycWindow is published and at most 2 business days", "video KYC not required");

      const w = rec(c.kycWaiverRule);
      if (w.waiverAvailable === true) {
        chk(sc, "kycWaiverRule has an effect (video KYC is required)", c.vkycSequencing !== "NOT_REQUIRED", "kycWaiverRule has no effect: video KYC is NOT_REQUIRED", "warning");
        if (isRecord(w.maxAmount)) chk(sc, "kycWaiverRule.maxAmount is a positive INR amount", Number(w.maxAmount.amount) > 0, "maxAmount must be a positive amount");
        else na(sc, "kycWaiverRule.maxAmount is a positive INR amount", "no amount limit");
        if (isRecord(w.maxTenure)) chk(sc, "kycWaiverRule.maxTenure is a positive tenure", Number(w.maxTenure.duration) > 0, "maxTenure must be a positive duration");
        else na(sc, "kycWaiverRule.maxTenure is a positive tenure", "no tenure limit");
        if (w.existingRelationshipRequired === true)
          chk(sc, "existing-customer waiver has etbCheckSupported", c.etbCheckSupported === true, "waiver for existing customers only, but etbCheckSupported is false: the waived booking can't run", "warning");
      } else na(sc, "kycWaiverRule is usable", "no waiver declared");

      if (strings(s.maturityOptionsSupported).some((m) => m.startsWith("AUTO_RENEW")))
        chk(sc, "AUTO_RENEW option → autoRenewalSupported is true", c.autoRenewalSupported === true, "auto-renew maturity option without autoRenewalSupported");
      else na(sc, "AUTO_RENEW option → autoRenewalSupported is true", "no auto-renew option");
      if (c.etbCheckSupported === true) chk(sc, "etbCheckSupported → also true at participant level", C.etbCheckSupported === true, "etbCheckSupported on the scheme but not at participant level");
      else na(sc, "etbCheckSupported → also true at participant level", "scheme has no existing-customer check");

      if (svc.includes("PREMATURE_FULL_WITHDRAWAL"))
        chk(sc, "PREMATURE_FULL_WITHDRAWAL → prematureWithdrawal.allowed is not false", rec(s.prematureWithdrawal).allowed !== false, "PREMATURE_FULL_WITHDRAWAL listed, but prematureWithdrawal.allowed is false");
      else na(sc, "PREMATURE_FULL_WITHDRAWAL → prematureWithdrawal.allowed is not false", "not listed");

      // FD 0.1.4: partial withdrawal is active; the terms and the servicing action must agree.
      const pwAllowed = rec(s.partialWithdrawal).allowed === true;
      // Paired only while the spec leaves PARTIAL_WITHDRAWAL unreserved; if reserved, `resv` below reports it.
      if (svc.includes("PARTIAL_WITHDRAWAL") && !reserved.has("PARTIAL_WITHDRAWAL"))
        chk(sc, "PARTIAL_WITHDRAWAL → partialWithdrawal.allowed is true", pwAllowed, "PARTIAL_WITHDRAWAL listed, but partialWithdrawal.allowed is not true");
      else if (pwAllowed)
        chk(sc, "partialWithdrawal.allowed → PARTIAL_WITHDRAWAL listed", false, "partialWithdrawal.allowed is true, but PARTIAL_WITHDRAWAL is not in servicingActionsSupported: not tested", "warning");
      else na(sc, "PARTIAL_WITHDRAWAL and partialWithdrawal.allowed agree", "neither declared");

      if (s.effectiveFrom != null) {
        chk(sc, "effectiveFrom is an ISO 8601 time with offset", isTimestamp(s.effectiveFrom), "effectiveFrom must be an ISO 8601 time with a timezone offset");
        if (isTimestamp(s.effectiveFrom) && isTimestamp(s.effectiveTo))
          chk(sc, "effectiveTo is after effectiveFrom", Date.parse(s.effectiveTo) > Date.parse(s.effectiveFrom), "effectiveTo is not after effectiveFrom");
      } else na(sc, "effectiveFrom is an ISO 8601 time with offset", "not set: treated as already effective");
      if (s.effectiveTo != null) chk(sc, "effectiveTo is an ISO 8601 time with offset", isTimestamp(s.effectiveTo), "effectiveTo must be an ISO 8601 time with a timezone offset");
      else na(sc, "effectiveTo is an ISO 8601 time with offset", "not set");
      if (isRecord(s.specialOffer)) {
        const o = s.specialOffer;
        const ts = isTimestamp(o.validFrom) && isTimestamp(o.validTo);
        if (chk(sc, "specialOffer: validFrom and validTo are ISO 8601 times with offset", ts, "specialOffer needs validFrom and validTo as ISO 8601 times with offsets"))
          chk(sc, "specialOffer: validTo is after validFrom", Date.parse(String(o.validTo)) > Date.parse(String(o.validFrom)), "specialOffer validTo is not after validFrom");
      } else na(sc, "specialOffer window is valid", "no offer");

      resv(sc, c.kycMethodsAccepted, "KYC method", "kycMethodsAccepted");
      resv(sc, c.servicingActionsSupported, "servicing action", "servicingActionsSupported");
      resv(sc, c.entityClassesAccepted, "entity class", "entityClassesAccepted");
      chk(sc, "loanAgainstDepositSupported not relied on (its types are reserved)", c.loanAgainstDepositSupported !== true, "loanAgainstDepositSupported needs LOAN_AGAINST_DEPOSIT and LIEN_MARK, reserved in this release; not tested", "warning");
      if (svc.length) chk(sc, "servicing actions only with Servicing declared", G.has("SERVICING"), "servicing actions listed but Servicing isn't declared; ignored", "warning");
      else na(sc, "servicing actions only with Servicing declared", "no servicing actions listed");
    }
  }
  return { ok: !findings.some((f) => f.level === "error"), findings, checks };
}
