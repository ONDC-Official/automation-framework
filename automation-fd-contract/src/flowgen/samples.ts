/**
 * Sample declarations, offered where a participant starts: two issuers and two investor apps.
 * Only the fields that shape flows are filled, in FD 0.1.4's names. Times are fixed so the
 * generated flows are the same on every run.
 */
import type { FdDeclaration } from "./declaration.js";

// Every action group.
const ALL = ["DISCOVERY", "BOOKING", "SERVICING", "DOCUMENTS", "GRIEVANCE"];
const money = (n: number): Record<string, unknown> => ({ amount: n.toFixed(2), currency: "INR", minorUnits: 2 });

// The axes a sample scheme varies on, named as in SchemeFacts; unset ones take scheme()'s defaults.
interface SchemeOptions {
  kyc?: string[];
  pay?: string[];
  vk?: string;
  vkw?: string;
  waiver?: Record<string, unknown>;
  mo?: string[];
  pf?: string[];
  maxNominees?: number;
  modes?: string[];
  renew?: boolean;
  etb?: boolean;
  svc?: string[];
  /** prematureWithdrawal.minimumHoldingPeriod in days; no holding period when unset. */
  hold?: number;
  partial?: boolean;
  offer?: Record<string, unknown>;
  sdc?: boolean;
}

// A valid FD 0.1.4 Scheme: the plainest booking (ISSUER_HOSTED, UPI, no video KYC) unless `o` says otherwise.
function scheme(id: string, o: SchemeOptions = {}): Record<string, unknown> {
  const vk = o.vk ?? "NOT_REQUIRED";
  return {
    schemeId: id,
    productClass: "REGULAR",
    effectiveFrom: "2026-12-01T00:00:00+05:30",
    payoutFrequencies: o.pf ?? ["CUMULATIVE"],
    maturityOptionsSupported: o.mo ?? ["CREDIT_TO_LINKED_ACCOUNT"],
    prematureWithdrawal: o.hold ? { allowed: true, minimumHoldingPeriod: { duration: o.hold, unit: "DAY" } } : { allowed: true },
    ...(o.partial ? { partialWithdrawal: { allowed: true, minimumWithdrawal: money(10000), multiples: money(1000) } } : {}),
    ...(o.offer ? { specialOffer: o.offer } : {}),
    capabilities: {
      entityClassesAccepted: ["INDIVIDUAL_RESIDENT"],
      kycMethodsAccepted: o.kyc ?? ["ISSUER_HOSTED"],
      paymentModesAccepted: o.pay ?? ["UPI"],
      servicingActionsSupported: o.svc ?? [],
      vkycSequencing: vk,
      // A window only when video KYC is required; validation warns when one is missing.
      ...(vk !== "NOT_REQUIRED" ? { vkycWindow: o.vkw ?? "P2BD" } : {}),
      ...(o.waiver ? { kycWaiverRule: o.waiver } : {}),
      etbCheckSupported: o.etb === true,
      nomination: {
        maxNominees: o.maxNominees ?? 1,
        modesSupported: o.modes ?? ["SIMULTANEOUS"],
        authenticationMethodsAccepted: ["AADHAAR_E_AUTHENTICATION"],
      },
      autoRenewalSupported: o.renew === true,
      loanAgainstDepositSupported: false,
      sameDayCancellationAfterBooking: { allowed: o.sdc === true },
    },
  };
}

/** Sample declarations by key; each generates with no finding at all (flowgen.generate.test.ts checks this). */
export const SAMPLE_DECLARATIONS: Readonly<Record<string, FdDeclaration>> = {
  /** An issuer with every group and two schemes that differ on most axes. */
  issuer_full: {
    participant: {
      role: "DEPOSIT_ISSUER",
      subscriberId: "fd.examplebank.in",
      actionGroups: ALL,
      capabilities: {
        etbCheckSupported: true,
        slaCommitments: [
          { obligation: "Video KYC after funding", window: "P2D" },
          { obligation: "Refund after a failed application", window: "P1D" },
          { obligation: "Grievance resolution", window: "P30D" },
        ],
        fieldConstraints: [{ field: "Address.line1", maxLength: 40 }],
      },
    },
    schemes: [
      scheme("S-1", {
        kyc: ["ISSUER_HOSTED", "CKYC_LOOKUP"],
        pay: ["UPI", "NET_BANKING"],
        vk: "AFTER_FUNDING",
        waiver: { waiverAvailable: true, maxAmount: money(50000), maxTenure: { duration: 365, unit: "DAY" }, firstDepositExcluded: false, existingRelationshipRequired: false },
        mo: ["AUTO_RENEW_PRINCIPAL", "CREDIT_TO_LINKED_ACCOUNT"],
        pf: ["CUMULATIVE", "QUARTERLY"],
        maxNominees: 3,
        modes: ["SIMULTANEOUS", "SUCCESSIVE"],
        renew: true,
        etb: true,
        svc: ["PREMATURE_FULL_WITHDRAWAL", "PARTIAL_WITHDRAWAL", "NOMINEE_UPDATE", "MATURITY_INSTRUCTION_UPDATE"],
        hold: 7,
        partial: true,
        offer: { validFrom: "2026-12-01T00:00:00+05:30", validTo: "2027-01-15T23:59:59+05:30" },
      }),
      scheme("S-2", { kyc: ["CKYC_LOOKUP"], pay: ["UPI"], sdc: true }),
    ],
  },
  /** An issuer that only lists schemes and books on one. */
  issuer_booking: {
    participant: { role: "DEPOSIT_ISSUER", subscriberId: "fd.examplebank.in", actionGroups: ["DISCOVERY", "BOOKING"], capabilities: { etbCheckSupported: false } },
    schemes: [scheme("S-1")],
  },
  /** An investor app with every group. */
  investor_full: {
    participant: {
      role: "INVESTOR_APP",
      subscriberId: "fd.exampledistributor.in",
      actionGroups: ALL,
      capabilities: {
        etbCheckSupported: true,
        kycMethodsAccepted: ["ISSUER_HOSTED", "CKYC_LOOKUP"],
        paymentModesAccepted: ["UPI", "NET_BANKING"],
        servicingActionsSupported: ["PREMATURE_FULL_WITHDRAWAL", "NOMINEE_UPDATE"],
      },
    },
    schemes: [],
  },
  /** An investor app that only books. */
  investor_booking: {
    participant: {
      role: "INVESTOR_APP",
      subscriberId: "fd.exampledistributor.in",
      actionGroups: ["DISCOVERY", "BOOKING"],
      capabilities: { etbCheckSupported: false, kycMethodsAccepted: ["ISSUER_HOSTED"], paymentModesAccepted: ["UPI"], servicingActionsSupported: [] },
    },
    schemes: [],
  },
};
