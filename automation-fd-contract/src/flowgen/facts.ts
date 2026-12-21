/**
 * Schemes as the rules see them. For an issuer under test: its declared schemes, reserved values
 * dropped, EITHER split into both video-KYC timings. For an investor app under test: three schemes
 * the mock issuer generates from what the app accepts: M-1 (video KYC after funding, auto-renewal,
 * a waiver, a field limit), M-2 (video KYC before funding), M-R (restricted on purpose).
 */
import { isRecord } from "../json.js";
import type { FdDeclaration } from "./declaration.js";
import { strings } from "./vocab.js";
import type { SchemeFacts } from "./types.js";

export interface FactsResult {
  schemes: SchemeFacts[];
  /** Schemes left out, with why (a reserved product class). */
  skipped: string[];
  /** Trace lines for the generation log. */
  log: string[];
}

const rec = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
const money = (n: number): Record<string, unknown> => ({ amount: n.toFixed(2), currency: "INR", minorUnits: 2 });
// EITHER means the issuer may run video KYC before or after funding: test both.
const vkycTimings = (v: unknown): string[] => (v === "EITHER" ? ["BEFORE_FUNDING", "AFTER_FUNDING"] : [typeof v === "string" ? v : "NOT_REQUIRED"]);

/** The schemes the rules run on, for the declaration's role (see the file comment). */
export function schemeFacts(decl: FdDeclaration, reserved: Set<string>): FactsResult {
  const active = (v: unknown): string[] => strings(v).filter((x) => !reserved.has(x));
  const P = decl.participant;
  const C = rec(P.capabilities);
  const skipped: string[] = [];
  const log: string[] = [];

  if (P.role === "DEPOSIT_ISSUER") {
    const schemes: SchemeFacts[] = [];
    for (const s of (decl.schemes ?? []).filter(isRecord)) {
      // A scheme without an id already failed validation; "?" only keeps this pass total.
      const id = typeof s.schemeId === "string" && s.schemeId ? s.schemeId : "?";
      if (typeof s.productClass === "string" && reserved.has(s.productClass)) {
        skipped.push(`Scheme ${id}: product class ${s.productClass} is reserved`);
        continue;
      }
      const c = rec(s.capabilities);
      const w = rec(c.kycWaiverRule);
      const nom = rec(c.nomination);
      const svc = active(c.servicingActionsSupported);
      schemes.push({
        id,
        kyc: active(c.kycMethodsAccepted),
        pay: strings(c.paymentModesAccepted),
        vk: vkycTimings(c.vkycSequencing),
        vkw: typeof c.vkycWindow === "string" ? c.vkycWindow : "",
        mo: strings(s.maturityOptionsSupported),
        pf: strings(s.payoutFrequencies),
        ec: active(c.entityClassesAccepted),
        nomination: { maxNominees: typeof nom.maxNominees === "number" ? nom.maxNominees : 1, modes: strings(nom.modesSupported) },
        renew: c.autoRenewalSupported === true,
        sdc: rec(c.sameDayCancellationAfterBooking).allowed === true,
        etb: c.etbCheckSupported === true,
        svc,
        pw: rec(s.prematureWithdrawal),
        partial: svc.includes("PARTIAL_WITHDRAWAL") && rec(s.partialWithdrawal).allowed === true,
        waiver: w.waiverAvailable === true && c.vkycSequencing !== "NOT_REQUIRED" ? w : null,
        offer: isRecord(s.specialOffer) ? s.specialOffer : null,
        effFrom: typeof s.effectiveFrom === "string" ? s.effectiveFrom : "",
        effTo: typeof s.effectiveTo === "string" ? s.effectiveTo : "",
        drop: [...strings(c.kycMethodsAccepted), ...strings(c.entityClassesAccepted), ...strings(c.servicingActionsSupported)].filter((v) => reserved.has(v)),
      });
    }
    return { schemes, skipped, log };
  }

  const kyc = active(C.kycMethodsAccepted);
  const pay = strings(C.paymentModesAccepted);
  const svc = active(C.servicingActionsSupported);
  const ec = active(C.entityClassesAccepted);
  // The mock issuer's schemes are built from what the app accepts; with nothing accepted there is
  // nothing to book (validation already reported it when Booking is declared).
  if (!kyc.length || !pay.length) return { schemes: [], skipped, log };
  const firstKyc = kyc[0] as string;
  const firstPay = pay[0] as string;
  // What the three mock schemes share; each below overrides what it is there to exercise.
  const base = {
    kyc,
    pay,
    pf: ["CUMULATIVE", "QUARTERLY"],
    ec: ec.length ? ec : ["INDIVIDUAL_RESIDENT"],
    sdc: false,
    etb: C.etbCheckSupported === true,
    pw: { allowed: true, minimumHoldingPeriod: { duration: 7, unit: "DAY" }, penaltyBasis: "RATE_REDUCTION", penaltyValue: { value: "1.00", basis: "PER_ANNUM" } },
    gen: true,
    offer: null,
    effFrom: "",
    effTo: "",
    waiver: null,
    drop: [],
  };
  const schemes: SchemeFacts[] = [
    {
      ...base,
      id: "M-1",
      vk: ["AFTER_FUNDING"],
      vkw: "P2BD",
      mo: ["AUTO_RENEW_PRINCIPAL", "CREDIT_TO_LINKED_ACCOUNT"],
      nomination: { maxNominees: 3, modes: ["SIMULTANEOUS", "SUCCESSIVE"] },
      renew: true,
      svc,
      partial: svc.includes("PARTIAL_WITHDRAWAL"),
      waiver: { waiverAvailable: true, maxAmount: money(50000) },
      fc: { field: "Address.line1", maxLength: 40 },
    },
    {
      ...base,
      id: "M-2",
      vk: ["BEFORE_FUNDING"],
      vkw: "P2BD",
      mo: ["CREDIT_TO_LINKED_ACCOUNT"],
      nomination: { maxNominees: 2, modes: ["SIMULTANEOUS"] },
      renew: false,
      svc: [],
      partial: false,
    },
    {
      ...base,
      id: "M-R",
      restricted: true,
      // Narrowed to one KYC method and one payment mode, so the app must offer only what the scheme allows.
      kyc: [firstKyc],
      pay: [firstPay],
      vk: ["NOT_REQUIRED"],
      vkw: "",
      mo: ["CREDIT_TO_LINKED_ACCOUNT"],
      pf: ["CUMULATIVE"],
      nomination: { maxNominees: 1, modes: ["SIMULTANEOUS"] },
      renew: false,
      svc: [],
      partial: false,
      etb: false,
    },
  ];
  log.push("Investor app: the mock issuer generates M-1 (video KYC after funding, auto-renewal, waiver, a field limit), M-2 (before funding), M-R (restricted)");
  return { schemes, skipped, log };
}
