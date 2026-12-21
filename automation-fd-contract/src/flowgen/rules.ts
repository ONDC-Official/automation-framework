/**
 * The capability map: each rule reads declared fields and instantiates a flow skeleton, once per
 * participant (`level: "participant"`) or once per scheme (`level: "scheme"`).
 *
 * Ported from the standalone flow generator (FD 0.1.2). FD 0.1.4 changes:
 * - nomination is always supported (`SchemeCapabilities.nomination`, `maxNominees` 1–4): R28 now
 *   refuses nominees over the limit and undeclared nomination modes; R39 always runs;
 * - PARTIAL_WITHDRAWAL is active, so R35 covers it as a money-moving servicing type;
 * - R56 (callbacks out of order, engine scenario 38) and R57 (answer times, scenario 103) replace
 *   the last two fixed flows; R58 (cancelled during the video KYC window) replaces
 *   fd_cancelled_after_funding, which no standalone rule covered.
 *
 * `needs` names an engine or transport feature a rule's flows wait on; `runnable.ts` turns it
 * into the runnable flag.
 */
import { ACTION_GROUPS, ELIGIBILITY_BLOCK_REASONS, MONEY_SERVICING, NOMINATION_MODES, SERVICING_TYPES, label, tenureText } from "./vocab.js";
import type { Params, Rule, RuleInstance, SchemeFacts } from "./types.js";
import { isRecord } from "../json.js";

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const records = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const amountOf = (v: unknown): string => (isRecord(v) ? String(v.amount ?? "") : String(v ?? ""));
// The scheme's AUTO_RENEW* maturity option, if any: renewal flows (R23, R50) book with it.
const autoRenew = (s: SchemeFacts): string | undefined => s.mo.find((v) => v.startsWith("AUTO_RENEW"));
const lowerFirst = (t: string): string => t.charAt(0).toLowerCase() + t.slice(1);

/** The first request of each action group: what R16 sends to show an undeclared group is refused. */
const FIRST_ACTION: Record<string, string> = {
  DISCOVERY: "discovery_schemes_query",
  BOOKING: "quote_request",
  SERVICING: "servicing_request_create",
  DOCUMENTS: "document_list",
  GRIEVANCE: "grievance_raise",
};

/** One instance when `cond` holds, none otherwise. */
const one = (cond: boolean, inst: () => RuleInstance): RuleInstance[] => (cond ? [inst()] : []);

/**
 * Every rule, in the order their flows are emitted (and so the order of the committed pack).
 * Most gate on `x.B` (BOOKING declared) and on `x.iss`: refusal and check flows aimed at what an
 * issuer enforces fire only when the issuer is under test; an investor app gets the mock issuer's
 * side of the same journeys instead. Flows that need a scheme but are run once use `x.S0`.
 */
export const RULES: Rule[] = [
  {
    id: "R01",
    level: "participant",
    reads: "Participant.actionGroups",
    when: "DISCOVERY declared (issuer: ASSUMPTION, the issuer answers discovery; the spec names INDEX as callee)",
    skeleton: "discovery",
    type: "main",
    needs: ["discovery.issuerAnswers"],
    run: (x) =>
      one(x.G.has("DISCOVERY"), () => ({
        id: "discovery",
        name: "Discovery",
        why: x.iss
          ? "ASSUMPTION: discovery is fetched from the issuer (spec callee is INDEX; publication not yet defined). Scheme list and capability profile compared with your declaration"
          : "your app discovers the mock schemes",
        p: {
          schemes: x.SCH.map((s) => ({ scheme: s.id, schx: "capabilities and terms as declared" + (s.offer ? ", with the specialOffer" : "") })),
          capx: x.iss ? "actionGroups and capabilities equal the declaration" : "the mock issuer's profile",
        },
      })),
  },
  {
    id: "R02",
    level: "participant",
    reads: "ParticipantCapabilities.etbCheckSupported, SchemeCapabilities.etbCheckSupported",
    when: "BOOKING declared and existing-customer check supported",
    skeleton: "booking_etb",
    type: "main",
    run: (x) => {
      const s = x.S0;
      // An issuer must also support the check on that scheme; for an investor app the
      // participant flag is enough, the mock issuer plays the existing-customer side.
      return s && x.B && x.C.etbCheckSupported === true && (s.etb || !x.iss)
        ? [{ id: "booking/etb", name: `Existing customer books (on ${s.id})`, why: "etbCheckSupported", p: x.base(s) }]
        : [];
    },
  },
  // R03–R06: generic booking failure paths, run once on the first unrestricted scheme.
  // Columns: rule id, skeleton, flow id, flow name, why, when.
  ...(
    [
      ["R03", "quote_expired", "fail/quote-expired", "Quote expires, then a fresh quote", "generic failure path", "BOOKING declared (generic failure path)"],
      ["R04", "pay_failed", "fail/payment", "Payment fails", "generic failure path", "BOOKING declared (generic failure path)"],
      ["R05", "deposit_failed", "fail/deposit-creation", "Funds realised, deposit creation fails, refund", "RefundTrigger DEPOSIT_CREATION_FAILED", "BOOKING declared (spec refund trigger DEPOSIT_CREATION_FAILED)"],
      ["R06", "resume", "fail/resume", "Investor leaves midway, then resumes", "generic failure path", "BOOKING declared (generic failure path)"],
    ] as const
  ).map(
    ([id, skeleton, fid, name, why, when]): Rule => ({
      id,
      level: "participant",
      reads: "Participant.actionGroups",
      when,
      skeleton,
      type: "failure",
      // application_resume is not drafted by the engine yet.
      ...(id === "R06" ? { needs: ["engine.resume"] } : {}),
      run: (x) => {
        const s = x.S0;
        return s && x.B ? [{ id: fid, name, why, p: x.base(s) }] : [];
      },
    }),
  ),
  {
    id: "R07",
    level: "participant",
    reads: "application_create x-fd-idempotency",
    when: "BOOKING declared",
    skeleton: "duplicate",
    type: "failure",
    scenarios: [12],
    run: (x) => (x.S0 && x.B ? [{ id: "fail/duplicate", name: "Same message sent five times", why: "x-fd-idempotency", p: x.base(x.S0) }] : []),
  },
  {
    id: "R08",
    level: "participant",
    reads: "eligibility_check x-fd-precondition",
    when: "BOOKING declared",
    skeleton: "consent_wd",
    type: "failure",
    run: (x) => (x.S0 && x.B ? [{ id: "fail/consent", name: "Consent withdrawn mid-journey", why: "x-fd-precondition on eligibility_check", p: x.base(x.S0) }] : []),
  },
  {
    id: "R09",
    level: "participant",
    reads: "Participant.role",
    when: "issuer under test, BOOKING declared",
    skeleton: "sig",
    type: "refusal",
    needs: ["transport.badSignature"],
    run: (x) =>
      x.S0 && x.iss && x.B ? [{ id: "refuse/signature", name: "Bad signature must be refused", why: "the issuer verifies signatures", p: x.base(x.S0) }] : [],
  },
  {
    id: "R10",
    level: "participant",
    reads: "x-fd-version-guard",
    when: "issuer under test, BOOKING declared",
    skeleton: "stale",
    type: "refusal",
    run: (x) =>
      x.S0 && x.iss && x.B ? [{ id: "refuse/stale", name: "Stale application version must be refused", why: "x-fd-version-guard", p: x.base(x.S0) }] : [],
  },
  {
    id: "R11",
    level: "participant",
    reads: "ParticipantCapabilities.fieldConstraints[*]",
    when: "issuer under test; one per constraint; the carrying message is found in the spec, in a declared action group",
    skeleton: "field_refused",
    type: "refusal",
    needs: ["directive.fieldLimit"],
    run: (x) => {
      // Only BOOKING and SERVICING requests carry party and deposit fields a limit can apply to.
      if (!x.iss || !(x.B || x.G.has("SERVICING"))) return [];
      const out: RuleInstance[] = [];
      for (const f of records(x.C.fieldConstraints)) {
        const field = typeof f.field === "string" ? f.field : "";
        // Only `Schema.property` paths can be traced to a carrying message; others are skipped.
        if (!/^[A-Z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/.test(field)) continue;
        const schema = field.split(".")[0] ?? "";
        const declared = x.carriers(schema).filter((a) => x.G.has(x.groupOf(a)));
        // Prefer a booking request, the journey every issuer runs; else the nearest declared one.
        const carrier = declared.find((a) => x.groupOf(a) === "BOOKING") ?? declared[0];
        const lim = (["maxLength", "minLength", "pattern", "enumSubset"] as const)
          .filter((k) => f[k] != null)
          .map((k) => `${k} ${k === "enumSubset" ? strs(f[k]).join("/") : String(f[k])}`)
          .join(", ");
        x.log("rule", `R11: ${field}: carried by ${x.carriers(schema).join(", ") || "none"} → uses ${carrier ?? "none"}`);
        // No declared message carries the field: nothing to send, so no flow (logged above).
        // party_submit runs inside an application, so that flow books with S0's terms.
        if (carrier)
          out.push({
            id: `refuse/field-${field}`,
            name: `${field} outside your limit must be refused`,
            why: `fieldConstraints: ${lim}; carried by ${carrier}`,
            p: { carrier, field, lim, fc: f, ...(carrier === "party_submit" ? { scheme: x.S0?.id ?? "" } : {}) },
            cov: ["Participant", "Field constraint", field],
          });
      }
      return out;
    },
  },
  {
    id: "R12",
    level: "participant",
    reads: "ParticipantCapabilities.slaCommitments",
    when: "issuer under test, commitments declared",
    skeleton: "sla",
    type: "check",
    needs: ["engine.sla"],
    run: (x) => {
      const sla = records(x.C.slaCommitments);
      return x.iss && sla.length
        ? [{ id: "sla/declared", name: "Declared SLA windows are kept", why: "slaCommitments", p: { sla: sla.map((c) => ({ obligation: c.obligation, window: c.window })) } }]
        : [];
    },
  },
  {
    id: "R13",
    level: "participant",
    reads: "Participant.actionGroups",
    when: "DOCUMENTS declared",
    skeleton: "documents",
    type: "main",
    needs: ["engine.documents"],
    run: (x) =>
      one(x.G.has("DOCUMENTS"), () => ({
        id: "documents",
        name: "Documents: receipt, interest and TDS certificates",
        why: "DOCUMENTS declared",
        // With BOOKING the flow books its own deposit first; without it, it uses one already in the sandbox.
        p: { ...(x.B && x.S0 ? x.base(x.S0, { book: true }) : {}), base: x.B && x.S0 ? `the deposit booked in ${x.S0.id}/booking/A` : "a deposit already in the sandbox (Booking not declared)", holdx: "" },
      })),
  },
  {
    id: "R14",
    level: "participant",
    reads: "Participant.actionGroups",
    when: "GRIEVANCE declared",
    skeleton: "grievance",
    type: "main",
    needs: ["engine.grievance"],
    run: (x) => one(x.G.has("GRIEVANCE"), () => ({ id: "grievance", name: "Grievance raised, updated, resolved", why: "GRIEVANCE declared", p: {} })),
  },
  {
    id: "R15",
    level: "participant",
    reads: "Participant.actionGroups",
    when: "GRIEVANCE declared",
    skeleton: "grievance_sla",
    type: "failure",
    needs: ["engine.grievance"],
    run: (x) => one(x.G.has("GRIEVANCE"), () => ({ id: "grievance/sla", name: "Overdue step escalates", why: "GRIEVANCE declared", p: {} })),
  },
  {
    id: "R16",
    level: "participant",
    reads: "Participant.actionGroups",
    when: "issuer under test; groups left out (DISCOVERY rests on the assumption that the issuer answers discovery)",
    skeleton: "group_off",
    type: "refusal",
    needs: ["directive.undeclaredGroup"],
    run: (x) => {
      const off = ACTION_GROUPS.filter((g) => !x.G.has(g));
      if (!x.iss || !off.length) return [];
      return [
        {
          id: "refuse/group",
          name: "An action from an undeclared group is refused",
          why: off.map(label).join(", ") + " not declared",
          p: { off: off.map((g) => ({ first: FIRST_ACTION[g], group: g })) },
        },
      ];
    },
  },
  {
    id: "R20",
    level: "scheme",
    reads: "SchemeCapabilities.kycMethodsAccepted, paymentModesAccepted, vkycSequencing, entityClassesAccepted; Scheme.maturityOptionsSupported",
    when: "BOOKING declared; variants so every value runs once (n = longest list)",
    skeleton: "booking",
    type: "main",
    scenarios: [1],
    run: (x, s) => {
      // The restricted mock scheme M-R has its own booking flow (R25).
      if (!x.B || s.restricted) return [];
      // Each axis is a declared list; an empty one falls back to the default value.
      const axes: [string, string[]][] = [
        ["KYC", s.kyc],
        ["Payment", s.pay],
        ["Video KYC", s.vk],
        ["Maturity", s.mo.length ? s.mo : ["CREDIT_TO_LINKED_ACCOUNT"]],
        ["Entity", s.ec.length ? s.ec : ["INDIVIDUAL_RESIDENT"]],
      ];
      // Variant i takes value i of each axis (wrapping shorter axes), so n = longest list covers every
      // value once. Mock schemes after M-1 book once: M-1 already exercises the app's choices.
      const n = s.gen && s.id !== "M-1" ? 1 : Math.max(...axes.map(([, a]) => a.length));
      x.log("rule", `R20 on ${s.id}: axes ${axes.map(([k, a]) => `${k} ${a.length}`).join(", ")} → ${n} variant${n > 1 ? "s" : ""}`);
      const seen = new Set<string>();
      const out: RuleInstance[] = [];
      for (let i = 0; i < n; i++) {
        const L = String.fromCharCode(65 + i);
        const pick: Record<string, string> = Object.fromEntries(axes.map(([k, a]) => [k, a[i % a.length] ?? ""]));
        // A coverage row only for the first variant that exercises each value.
        const covs: string[][] = [];
        for (const [k] of axes) {
          const v = pick[k] ?? "";
          if (!seen.has(k + v)) {
            seen.add(k + v);
            covs.push([s.id, k, label(v)]);
          }
        }
        out.push({
          id: `${s.id}/booking/${L}`,
          name: `Booking ${s.id} / ${L}: ${label(pick.KYC ?? "")} KYC, pays by ${label(pick.Payment ?? "")}`,
          why: `video KYC ${label(pick["Video KYC"] ?? "").toLowerCase()}, ${label(pick.Maturity ?? "").toLowerCase()} at maturity, ${label(pick.Entity ?? "").toLowerCase()}`,
          p: x.base(s, {
            kyc: pick.KYC,
            pay: pick.Payment,
            vk: pick["Video KYC"],
            entityClass: pick.Entity,
            mi: ", maturityInstruction " + (pick.Maturity ?? ""),
            // A waived scheme books outside its waiver here; R21 covers the waived case.
            amt: s.waiver ? ", outside the kycWaiverRule so video KYC applies" : "",
          }),
          covs,
        });
      }
      return out;
    },
  },
  {
    id: "R21",
    level: "scheme",
    reads: "SchemeCapabilities.kycWaiverRule",
    when: "waiverAvailable and video KYC required",
    skeleton: "waived",
    type: "main",
    run: (x, s) => {
      const w = s.waiver;
      if (!x.B || !w) return [];
      const lim =
        [
          w.maxAmount ? "amount at or below " + amountOf(w.maxAmount) : "",
          w.maxTenure ? "tenure at or below " + tenureText(w.maxTenure) : "",
          w.firstDepositExcluded ? "not a first deposit" : "",
          w.existingRelationshipRequired ? "existing customer" : "",
        ]
          .filter(Boolean)
          .join(", ") || "within the declared waiver rule";
      return [
        {
          id: `${s.id}/vkyc-waived`,
          name: "Video KYC waived under the scheme's rule",
          why: `kycWaiverRule: ${lim}`,
          // notFirst and etbW make the skeleton set up a prior deposit or an existing customer, so every
          // declared waiver condition holds.
          p: x.base(s, { vk: "NOT_REQUIRED", amt: ", " + lim, notFirst: w.firstDepositExcluded === true, etbW: w.existingRelationshipRequired === true && s.etb, base: s.id + "/booking/A" }),
          cov: [s.id, "KYC waiver", "waived"],
        },
      ];
    },
  },
  {
    id: "R22",
    level: "scheme",
    reads: "SchemeCapabilities.vkycSequencing, vkycWindow",
    when: "AFTER_FUNDING (or EITHER)",
    skeleton: "vkyc_missed",
    type: "failure",
    run: (x, s) =>
      x.B && !s.restricted && s.vk.includes("AFTER_FUNDING")
        ? [{ id: `${s.id}/vkyc-missed`, name: "Video KYC window missed, money refunded", why: "vkycSequencing AFTER_FUNDING; timed by the declared vkycWindow", p: x.base(s, { vk: "AFTER_FUNDING" }) }]
        : [],
  },
  {
    id: "R23",
    level: "scheme",
    reads: "SchemeCapabilities.autoRenewalSupported, Scheme.maturityOptionsSupported",
    when: "auto-renewal supported, an AUTO_RENEW option, and SERVICING declared (on_lifecycle_event and deposit_read are SERVICING actions)",
    skeleton: "renewal",
    type: "main",
    needs: ["engine.lifecycle"],
    run: (x, s) => {
      const mo = autoRenew(s);
      return x.B && x.G.has("SERVICING") && s.renew && mo
        ? [{ id: `${s.id}/renewal`, name: "Auto-renewal at maturity", why: "autoRenewalSupported", p: x.base(s, { mi: ", maturityInstruction " + mo, mo }), cov: [s.id, "Auto-renewal", "on"] }]
        : [];
    },
  },
  {
    id: "R24",
    level: "scheme",
    reads: "(mock issuer) ParticipantCapabilities.fieldConstraints",
    when: "investor app under test, first mock scheme, DISCOVERY declared (the limit is read through discovery_capability_read)",
    skeleton: "field_limit",
    type: "refusal",
    needs: ["discovery.issuerAnswers"],
    run: (x, s) =>
      x.B && x.G.has("DISCOVERY") && s.fc
        ? [
            {
              id: `${s.id}/field-limit`,
              name: "Your app keeps to the issuer's field limit",
              why: `the mock issuer declares ${s.fc.field} maxLength ${s.fc.maxLength}`,
              p: { field: s.fc.field, max: s.fc.maxLength },
              cov: [s.id, "Field constraint", s.fc.field],
            },
          ]
        : [],
  },
  {
    id: "R25",
    level: "scheme",
    reads: "(mock issuer) a restricted SchemeCapabilities",
    when: "investor app under test, scheme M-R",
    skeleton: "restricted",
    type: "refusal",
    run: (x, s) =>
      x.B && s.restricted
        ? [
            {
              id: `${s.id}/respect`,
              name: `Your app stays within ${s.id}`,
              why: `${s.id} accepts one KYC method, one payment mode, no video KYC, one nominee in one mode, no auto-renewal`,
              p: x.base(s, {
                kyc: s.kyc[0],
                pay: s.pay[0],
                vk: "NOT_REQUIRED",
                mi: ", maturityInstruction CREDIT_TO_LINKED_ACCOUNT (the only option)",
                payx: "; offering any other mode fails the step",
              }),
              covs: [
                [s.id, "Nomination", "max 1"],
                [s.id, "Video KYC", "Not required"],
                [s.id, "Auto-renewal", "off"],
              ],
            },
          ]
        : [],
  },
  {
    id: "R26",
    level: "scheme",
    reads: "SchemeCapabilities.sameDayCancellationAfterBooking.allowed",
    when: "issuer; allowed",
    skeleton: "cancel",
    type: "main",
    needs: ["engine.cancelAfterBooking"],
    run: (x, s) => (x.iss && x.B && s.sdc ? [{ id: `${s.id}/cancel`, name: "Cancel after booking, before the value date", why: "sameDayCancellationAfterBooking allowed", p: x.base(s) }] : []),
  },
  {
    id: "R27",
    level: "scheme",
    reads: "SchemeCapabilities.sameDayCancellationAfterBooking.allowed",
    when: "issuer; not allowed",
    skeleton: "cancel_refused",
    type: "refusal",
    run: (x, s) =>
      x.iss && x.B && !s.sdc ? [{ id: `${s.id}/cancel-refused`, name: "Cancel after booking must be refused", why: "sameDayCancellationAfterBooking not allowed", p: x.base(s) }] : [],
  },
  {
    id: "R28",
    level: "scheme",
    reads: "SchemeCapabilities.nomination.maxNominees, modesSupported",
    when: "issuer; one over the nominee limit, and each nomination mode the scheme does not accept",
    skeleton: "nominee_limit",
    type: "refusal",
    run: (x, s) => {
      if (!x.iss || !x.B) return [];
      const out: RuleInstance[] = [
        {
          id: `${s.id}/nominee-limit`,
          name: `More than ${s.nomination.maxNominees} nominee${s.nomination.maxNominees > 1 ? "s" : ""} must be refused`,
          why: "nomination.maxNominees; NOMINEE_LIMIT_EXCEEDED",
          p: x.base(s, { overLimit: s.nomination.maxNominees + 1 }),
          cov: [s.id, "Nomination", `max ${s.nomination.maxNominees}`],
        },
      ];
      for (const mode of NOMINATION_MODES.filter((m) => !s.nomination.modes.includes(m)))
        out.push({
          id: `${s.id}/nominee-mode-${mode}`,
          name: `${label(mode)} nomination must be refused on ${s.id}`,
          why: "not in nomination.modesSupported; NOMINATION_MODE_NOT_SUPPORTED",
          skeleton: "nominee_mode",
          p: x.base(s, { badMode: mode }),
        });
      return out;
    },
  },
  {
    id: "R29",
    level: "scheme",
    reads: "SchemeCapabilities.paymentModesAccepted (across schemes)",
    when: "issuer; a mode another scheme accepts",
    skeleton: "pay_refused",
    type: "refusal",
    run: (x, s) =>
      // Only modes another declared scheme accepts: those show the issuer enforces terms per scheme.
      x.iss && x.B
        ? [...x.U.pay]
            .filter((v) => !s.pay.includes(v))
            .map((v) => ({ id: `${s.id}/pay-refused-${v}`, name: `${label(v)} must be refused on ${s.id}`, why: "accepted on another of your schemes, not this one", p: x.base(s, { bad: v }) }))
        : [],
  },
  {
    id: "R30",
    level: "scheme",
    reads: "SchemeCapabilities.kycMethodsAccepted (across schemes)",
    when: "issuer; a method another scheme accepts",
    skeleton: "kyc_refused",
    type: "refusal",
    needs: ["engine.kycOutcomes"],
    run: (x, s) =>
      // As R29, for KYC methods.
      x.iss && x.B
        ? [...x.U.kyc]
            .filter((v) => !s.kyc.includes(v))
            .map((v) => ({ id: `${s.id}/kyc-refused-${v}`, name: `${label(v)} KYC must be refused on ${s.id}`, why: "accepted on another of your schemes, not this one", p: x.base(s, { bad: v }) }))
        : [],
  },
  {
    id: "R31",
    level: "scheme",
    reads: "Scheme.amountBounds, tenureOptions (values read from the declaration at run time)",
    when: "issuer; every scheme",
    skeleton: "boundary",
    type: "check",
    // Only the scheme id here: the bound amounts and the unoffered tenure are filled in per session
    // by refusalShape in fixtures.ts, so the pack does not depend on declared values.
    run: (x, s) => (x.iss && x.B ? [{ id: `${s.id}/boundary`, name: "Boundary quotes", why: "amountBounds and tenureOptions", p: { scheme: s.id } }] : []),
  },
  {
    id: "R32",
    level: "scheme",
    reads: "Scheme.payoutFrequencies, compounding",
    when: "issuer; one per payout frequency",
    skeleton: "arith",
    type: "check",
    needs: ["engine.arithmetic"],
    run: (x, s) =>
      x.iss && x.B
        ? s.pf.map((v) => ({ id: `${s.id}/arith-${v}`, name: `Quote arithmetic: ${label(v)} payout`, why: "payoutFrequencies; the scheme's compounding", p: { scheme: s.id, pf: v }, cov: [s.id, "Payout", label(v)] }))
        : [],
  },
  {
    id: "R33",
    level: "scheme",
    reads: "Scheme.specialOffer",
    when: "issuer; offer declared",
    skeleton: "offer",
    type: "check",
    needs: ["engine.offer"],
    run: (x, s) => {
      const o = s.offer;
      return x.iss && x.B && o
        ? [{ id: `${s.id}/offer`, name: "Special offer applies only inside its window", why: `specialOffer ${String(o.validFrom ?? "")} to ${String(o.validTo ?? "")}`, p: {}, cov: [s.id, "Special offer", "window"] }]
        : [];
    },
  },
  {
    id: "R34",
    level: "scheme",
    reads: "Scheme.effectiveTo",
    when: "issuer; effectiveTo declared",
    skeleton: "expired",
    type: "check",
    run: (x, s) => (x.iss && x.B && s.effTo ? [{ id: `${s.id}/expired`, name: "Scheme can't be quoted after effectiveTo", why: `effectiveTo ${s.effTo}`, p: { scheme: s.id } }] : []),
  },
  {
    id: "R35",
    level: "scheme",
    reads: "SchemeCapabilities.servicingActionsSupported, Scheme.prematureWithdrawal, Scheme.partialWithdrawal",
    when: "SERVICING declared; one per active type",
    skeleton: "svc",
    type: "main",
    needs: ["engine.servicing"],
    run: (x, s) => {
      if (!x.G.has("SERVICING") || s.restricted) return [];
      return s.svc.map((v) => {
        const money = MONEY_SERVICING.has(v);
        const hold = isRecord(s.pw.minimumHoldingPeriod) ? s.pw.minimumHoldingPeriod : null;
        return {
          id: `${s.id}/svc-${v}`,
          name: label(v),
          why: "servicingActionsSupported",
          p: {
            ...(x.B ? x.base(s, { book: true }) : {}),
            type: v,
            money,
            pen: "per the declared penaltyBasis and penaltyValue",
            base: x.B ? `the deposit booked in ${s.id}/booking/A` : `a deposit on ${s.id} already in the sandbox (Booking not declared)`,
            // A money-moving request must wait out the minimum holding period (R36 tests inside it).
            holdx: money && hold ? `; test clock past the ${tenureText(hold)} minimum holding period` : "",
          },
          cov: [s.id, "Servicing", label(v)],
        };
      });
    },
  },
  {
    id: "R36",
    level: "scheme",
    reads: "Scheme.prematureWithdrawal.minimumHoldingPeriod",
    when: "issuer; PREMATURE_FULL_WITHDRAWAL declared",
    skeleton: "pw_holding",
    type: "check",
    needs: ["engine.servicing"],
    run: (x, s) => {
      const hold = s.pw.minimumHoldingPeriod;
      return x.iss && x.G.has("SERVICING") && s.svc.includes("PREMATURE_FULL_WITHDRAWAL") && isRecord(hold)
        ? [
            {
              id: `${s.id}/pw-holding`,
              name: "Withdrawal inside the minimum holding period is refused",
              why: `minimumHoldingPeriod ${tenureText(hold)}`,
              p: x.base(s, { hold: tenureText(hold), book: x.B }),
            },
          ]
        : [];
    },
  },
  {
    id: "R37",
    level: "scheme",
    reads: "SchemeCapabilities.servicingActionsSupported",
    when: "issuer; an active type left out",
    skeleton: "svc_refused",
    type: "refusal",
    needs: ["engine.servicing"],
    run: (x, s) => {
      if (!x.iss || !x.G.has("SERVICING")) return [];
      // One left-out type is enough; reserved types are skipped (reserved values are R46's).
      const nd = SERVICING_TYPES.find((v) => !x.reserved.has(v) && !s.svc.includes(v));
      return nd ? [{ id: `${s.id}/svc-refused`, name: `${label(nd)} must be refused on ${s.id}`, why: "not in servicingActionsSupported", p: { type: nd } }] : [];
    },
  },
  {
    id: "R38",
    level: "scheme",
    reads: "KycWaiverRule.maxAmount, maxTenure, firstDepositExcluded, existingRelationshipRequired",
    when: "issuer; waiver declared; one per declared condition",
    skeleton: "waiver_miss",
    type: "check",
    run: (x, s) => {
      const w = s.waiver;
      if (!x.iss || !x.B || !w) return [];
      // One flow per declared condition, each breaking that condition alone.
      const c: [string, string][] = [];
      if (w.maxAmount) c.push(["amount", "Amount just above maxAmount " + amountOf(w.maxAmount)]);
      if (w.maxTenure) c.push(["tenure", "Tenure just above maxTenure " + tenureText(w.maxTenure)]);
      if (w.firstDepositExcluded) c.push(["first", "The investor's first deposit with you"]);
      if (w.existingRelationshipRequired) c.push(["ntb", "A new-to-bank investor"]);
      return c.map(([k, t]) => ({
        id: `${s.id}/waiver-miss-${k}`,
        name: `Video KYC still required: ${lowerFirst(t)}`,
        why: "kycWaiverRule: the waiver does not cover this case",
        p: x.base(s, { vk: s.vk[0], amt: ", " + t.toLowerCase() + ", every other waiver condition met", miss: t }),
      }));
    },
  },
  {
    id: "R39",
    level: "participant",
    reads: "Nomination: nominee-or-declaration is mandatory",
    when: "BOOKING declared (every 0.1.4 scheme supports nomination, so the no-nominee declaration is tested once)",
    skeleton: "booking",
    type: "main",
    run: (x) =>
      x.S0 && x.B
        // nom false swaps the NOMINEE block for NO_NOMINEE in the booking skeleton.
        ? [{ id: "booking/no-nominee", name: `Investor declares no nominee (on ${x.S0.id})`, why: "nominee-or-declaration is mandatory", p: x.base(x.S0, { nom: false }) }]
        : [],
  },
  {
    id: "R40",
    level: "scheme",
    reads: "Scheme.effectiveFrom",
    when: "issuer; effectiveFrom in the future",
    skeleton: "not_yet",
    type: "check",
    run: (x, s) =>
      // Read against the wall clock: the same declaration stops producing this flow once effectiveFrom passes.
      x.iss && x.B && s.effFrom && Date.parse(s.effFrom) > Date.now()
        ? [{ id: `${s.id}/not-yet`, name: "Scheme can't be quoted before effectiveFrom", why: `effectiveFrom ${s.effFrom}`, p: { scheme: s.id, from: s.effFrom } }]
        : [],
  },
  {
    id: "R41",
    level: "participant",
    reads: "Participant.actionGroups",
    when: "BOOKING declared (guide: document rejected, corrected without reset)",
    skeleton: "doc_resubmit",
    type: "failure",
    run: (x) =>
      x.S0 && x.B
        ? [
            {
              id: "fail/document-resubmit",
              name: "Document rejected, corrected without restarting",
              why: "on_action_required RESUBMIT_DOCUMENT; party_submit re-submitted with corrections without restarting",
              p: x.base(x.S0),
            },
          ]
        : [],
  },
  {
    id: "R42",
    level: "participant",
    reads: "SchemeCapabilities.kycMethodsAccepted",
    when: "BOOKING declared and a scheme accepts ISSUER_HOSTED (dual-callback contract)",
    skeleton: "kyc_lost",
    type: "failure",
    needs: ["engine.kycOutcomes"],
    run: (x) => {
      // The first scheme with issuer-hosted KYC, not necessarily S0: only that method has a redirect leg.
      const s = x.B ? x.SCH.find((c) => !c.restricted && c.kyc.includes("ISSUER_HOSTED")) : undefined;
      return s
        ? [
            {
              id: "fail/kyc-redirect-lost",
              name: `KYC redirect lost, the server leg moves the journey (on ${s.id})`,
              why: "dual-callback contract: a browser closed mid-redirect must not strand an application",
              p: x.base(s, { kyc: "ISSUER_HOSTED" }),
            },
          ]
        : [];
    },
  },
  {
    id: "R43",
    level: "participant",
    reads: "FdEnvelope.ttl",
    when: "BOOKING declared",
    skeleton: "ttl",
    type: "refusal",
    needs: ["transport.expiredTtl"],
    run: (x) =>
      x.S0 && x.B
        ? [
            {
              id: "refuse/ttl",
              name: x.iss ? "A message past its ttl must be refused" : "Your app refuses a callback past its ttl",
              why: "FdEnvelope.ttl: arriving after its ttl is rejected with a PROTOCOL class error",
              p: x.base(x.S0),
            },
          ]
        : [],
  },
  {
    id: "R44",
    level: "participant",
    reads: "application_confirm, FD-PRODUCT-0011",
    when: "issuer under test, BOOKING declared",
    skeleton: "digest",
    type: "refusal",
    run: (x) =>
      x.S0 && x.iss && x.B
        ? [{ id: "refuse/quote-digest", name: "Confirm with terms other than the quote must be refused", why: "FD-PRODUCT-0011 QUOTE_DIGEST_MISMATCH", p: x.base(x.S0) }]
        : [],
  },
  {
    id: "R45",
    level: "participant",
    reads: "Application established fields, FD-PROTOCOL-0012",
    when: "issuer under test, BOOKING declared",
    skeleton: "mismatch",
    type: "refusal",
    run: (x) =>
      x.S0 && x.iss && x.B
        ? [{ id: "refuse/data-mismatch", name: "A value contradicting an established one must be refused", why: "FD-PROTOCOL-0012 with fieldPath", p: x.base(x.S0) }]
        : [],
  },
  {
    id: "R46",
    level: "participant",
    reads: "x-fd-reserved-values",
    when: "BOOKING declared (guide: unsupported values are rejected, not ignored)",
    skeleton: "reserved_val",
    type: "refusal",
    run: (x) =>
      x.S0 && x.B
        ? [
            {
              id: "refuse/reserved-value",
              name: x.iss ? "A reserved value must be rejected, not processed" : "Your app rejects a reserved value",
              why: "unsupported values are rejected with an ELIGIBILITY or PRODUCT class error, never ignored",
              p: x.base(x.S0),
            },
          ]
        : [],
  },
  {
    id: "R47",
    level: "participant",
    reads: "application_confirm x-fd-idempotency; webhooks",
    when: "BOOKING declared",
    skeleton: "redeliver",
    type: "failure",
    scenarios: [12],
    run: (x) =>
      x.S0 && x.B
        ? [
            {
              id: "fail/redelivery",
              name: x.iss ? "Confirm replayed five times, one deposit" : "Booking webhooks redelivered five times, one deposit",
              why: x.iss
                ? "x-fd-idempotency: a replayed confirm must not create a second deposit"
                : "on_deposit_booked and on_payment_status delivered five times concurrently; one deposit, one row, one notification",
              p: x.base(x.S0),
            },
          ]
        : [],
  },
  {
    id: "R48",
    level: "participant",
    reads: "EligibilityOutcome.status BLOCKED, blockReason",
    when: "BOOKING declared; issuer: one per blockReason; investor app: one with no reason",
    skeleton: "blocked",
    type: "failure",
    needs: ["engine.eligibilityBlocked"],
    run: (x) => {
      const s = x.S0;
      if (!x.B || !s) return [];
      // An issuer is tested on every reason it may block for; an investor app only on stopping.
      if (x.iss)
        return ELIGIBILITY_BLOCK_REASONS.map((r) => ({
          id: `fail/blocked-${r.toLowerCase()}`,
          name: `Eligibility blocked: ${label(r)}`,
          why: "BLOCKED ends the journey at step 5; REJECTED with the matching RejectionReason",
          p: x.base(s, { br: r, brx: `, blockReason ${r}, with a remedy`, rrx: `, reason ${r}` }),
        }));
      return [
        {
          id: "fail/blocked",
          name: "Eligibility blocked, your app stops",
          why: "on BLOCKED the investor app must not continue the journey with this issuer",
          p: x.base(s, { br: "", brx: " with no blockReason (some blocks cannot lawfully be explained)", rrx: "" }),
        },
      ];
    },
  },
  {
    id: "R49",
    level: "scheme",
    reads: "Scheme.payoutFrequencies",
    when: "SERVICING declared; the scheme has a non-cumulative payout",
    skeleton: "payout_failed",
    type: "failure",
    needs: ["engine.lifecycle"],
    run: (x, s) => {
      // A cumulative deposit pays nothing until maturity, so there is no periodic payout to fail.
      const pf = s.pf.find((v) => v !== "CUMULATIVE");
      return x.G.has("SERVICING") && !s.restricted && pf
        ? [
            {
              id: `${s.id}/payout-failed`,
              name: "Interest payout fails on a closed account",
              why: "INTEREST_PAYOUT_FAILED: a closed or frozen payout account must not silently swallow a payout",
              p: {
                ...(x.B ? x.base(s, { book: true }) : {}),
                scheme: s.id,
                forcer: x.iss ? "your sandbox forces it" : "the mock issuer forces it",
                base: x.B ? `the deposit booked in ${s.id}/booking/A` : `a deposit on ${s.id} already in the sandbox (Booking not declared)`,
                holdx: ", paying " + label(pf).toLowerCase() + " interest",
              },
            },
          ]
        : [];
    },
  },
  {
    id: "R50",
    level: "scheme",
    reads: "SchemeCapabilities.autoRenewalSupported, LifecycleEvent.maturityNotice",
    when: "as R23 (auto-renewal, an AUTO_RENEW option, SERVICING declared)",
    skeleton: "scheme_wd",
    type: "failure",
    needs: ["engine.lifecycle"],
    run: (x, s) => {
      const mo = autoRenew(s);
      return x.B && x.G.has("SERVICING") && s.renew && mo
        ? [
            {
              id: `${s.id}/scheme-withdrawn`,
              name: "Scheme withdrawn before maturity, notice in advance",
              why: "maturityNotice: name the substitute scheme or state the proceeds will be credited, in MATURITY_DUE, in advance",
              p: {
                ...x.base(s, { book: true }),
                scheme: s.id,
                forcer: x.iss ? "your sandbox forces it" : "the mock issuer forces it",
                base: `the deposit booked in ${s.id}/renewal's booking`,
                holdx: ", maturityInstruction " + mo,
              },
            },
          ]
        : [];
    },
  },
  {
    id: "R51",
    level: "participant",
    reads: "kyc_status_read, KycStanding.kycRecord",
    when: "BOOKING declared",
    skeleton: "kyc_standing",
    type: "main",
    run: (x) =>
      x.S0 && x.B ? [{ id: "kyc/standing", name: "KYC standing read before collecting documents", why: "kyc_status_read; an undetermined answer is not a negative one", p: x.base(x.S0) }] : [],
  },
  {
    id: "R52",
    level: "participant",
    reads: "eligibility_check and kyc_status_read x-fd-precondition",
    when: "issuer under test, BOOKING declared",
    skeleton: "no_consent",
    type: "refusal",
    needs: ["directive.noConsent"],
    run: (x) =>
      x.S0 && x.iss && x.B
        ? [{ id: "refuse/no-consent", name: "Identity lookups without consent must be refused", why: "x-fd-precondition: a GRANTED consent naming this issuer", p: x.base(x.S0) }]
        : [],
  },
  {
    id: "R53",
    level: "participant",
    reads: "Participant.actionGroups (on_sla_escalation is a GRIEVANCE webhook)",
    when: "BOOKING and GRIEVANCE declared",
    skeleton: "app_sla",
    type: "failure",
    needs: ["engine.grievance"],
    run: (x) =>
      x.S0 && x.B && x.G.has("GRIEVANCE")
        ? [
            {
              id: "fail/application-sla",
              name: "An application overruns its window and escalates",
              why: "no application may occupy a non-terminal state beyond its SLA without on_sla_escalation",
              p: x.base(x.S0),
            },
          ]
        : [],
  },
  {
    id: "R54",
    level: "participant",
    reads: "RefundTrigger AMOUNT_MISMATCH, ELIGIBILITY_REJECTED_AFTER_FUNDING",
    when: "BOOKING declared",
    skeleton: "refund_amount",
    type: "failure",
    run: (x) =>
      x.S0 && x.B
        ? [
            { id: "fail/refund-amount", name: "Paid amount differs from the instruction, refund", why: "RefundTrigger AMOUNT_MISMATCH", p: x.base(x.S0) },
            {
              id: "fail/refund-eligibility",
              skeleton: "refund_elig",
              name: "Not eligible after funding, refund",
              why: "RefundTrigger ELIGIBILITY_REJECTED_AFTER_FUNDING",
              p: x.base(x.S0),
            },
          ]
        : [],
  },
  {
    id: "R55",
    level: "scheme",
    reads: "SchemeCapabilities.vkycSequencing",
    when: "AFTER_FUNDING (or EITHER)",
    skeleton: "refund_vkyc",
    type: "failure",
    needs: ["engine.vkycAfterFunding"],
    run: (x, s) =>
      x.B && !s.restricted && s.vk.includes("AFTER_FUNDING")
        ? [{ id: `${s.id}/vkyc-rejected`, name: "Video KYC rejected after funding, refund", why: "RefundTrigger KYC_REJECTED_AFTER_FUNDING", p: x.base(s, { vk: "AFTER_FUNDING" }) }]
        : [],
  },
  {
    id: "R56",
    level: "participant",
    reads: "x-fd-version-guard; callbacks and webhooks carry the application version",
    when: "investor app under test, BOOKING declared, a scheme accepts ISSUER_HOSTED",
    skeleton: "out_of_order",
    type: "failure",
    scenarios: [38],
    run: (x) => {
      // The race needs both a kyc_initiate callback and an on_kyc_status webhook: issuer-hosted KYC.
      const s = !x.iss && x.B ? x.SCH.find((c) => !c.restricted && c.kyc.includes("ISSUER_HOSTED")) : undefined;
      return s
        ? [
            {
              id: "fail/out-of-order",
              name: "A late callback carries an older version; your app keeps the newer one",
              why: "engine scenario 38: callbacks may arrive out of order; the highest version seen wins",
              p: x.base(s, { kyc: "ISSUER_HOSTED" }),
            },
          ]
        : [];
    },
  },
  {
    id: "R57",
    level: "participant",
    reads: "x-fd-mode SYNC; x-fd-sla",
    when: "issuer under test, BOOKING declared",
    skeleton: "answer_times",
    type: "check",
    scenarios: [103],
    run: (x) => {
      if (!x.iss || !x.B || !x.S0) return [];
      // Each sample is one `each` entry the answer_times skeleton repeats its block for.
      const samples = (n: number): Params[] => Array.from({ length: n }, (_, i) => ({ n: i + 1, of: n }));
      return [
        {
          id: "check/answer-times",
          name: "SYNC answers come back within their budget",
          why: "engine scenario 103: 20 timed samples each of quote_request and application_read",
          p: x.base(x.S0, { quoteSamples: samples(20), readSamples: samples(20) }),
        },
      ];
    },
  },
  {
    id: "R58",
    level: "scheme",
    reads: "SchemeCapabilities.vkycSequencing",
    when: "AFTER_FUNDING (or EITHER): the investor cancels after funding, inside the video KYC window",
    skeleton: "cancel_in_vkyc",
    type: "failure",
    run: (x, s) =>
      x.B && !s.restricted && s.vk.includes("AFTER_FUNDING")
        ? [
            {
              id: `${s.id}/cancel-in-vkyc`,
              name: "Cancelled while video KYC is pending, money refunded",
              why: "vkycSequencing AFTER_FUNDING: funds are realised before the deposit exists, so a cancellation raises a refund (trigger INVESTOR_CANCELLATION)",
              p: x.base(s, { vk: "AFTER_FUNDING" }),
            },
          ]
        : [],
  },
];
