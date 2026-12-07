/**
 * The 60 certification scenarios (fd/upstream/scenarios.json, from the protocol repository's
 * testing guide) and, for each, how far the workbench can run it today. The labels are kept
 * honest: a scenario is `automated` only when every outcome it names is checked.
 *
 *   automated       every outcome the scenario names is checked by the runner
 *   partial         the runner checks part of it; `note` says what is not modelled yet
 *   needs-feature   the workbench issuer does not model what it needs yet; `note` says what
 *   investor-app    it tests an investor app's own behaviour, which the protocol cannot observe
 *                   from outside (de-duplication, keeping the highest version): needs a person
 *   out-of-scope    it needs the ONDC gateway (phase 10)
 */
import { readFileSync } from "node:fs";

export type Coverage = "automated" | "partial" | "needs-feature" | "investor-app" | "out-of-scope";

export interface ScenarioInfo {
  number: number;
  section: string;
  /** The scenario as the testing guide states it (Markdown). */
  text: string;
  coverage: Coverage;
  /** What is checked, or what is missing. */
  note: string;
  /** Moves the issuer's business clock: runs only against the workbench's own issuer. */
  needsClock?: boolean;
  /** Needs a PAN the issuer under test knows (RunTarget.knownPan); skipped without one. */
  needsKnownPan?: boolean;
  /** Tests the workbench's own investor app rather than the issuer under test. */
  againstInvestorApp?: boolean;
}

const COVERAGE: Record<number, Omit<ScenarioInfo, "number" | "section" | "text">> = {
  1: { coverage: "partial", note: "Quote, create, KYC initiation, party details, confirm, payment, booked. The KYC outcome itself (hosted flow, on_kyc_status) is not modelled: kyc_initiate is simply accepted." },
  2: { coverage: "partial", needsKnownPan: true, note: "ELIGIBILITY_CHECK consent, eligibility_check on a PAN the issuer holds → ETB_CONFIRMED, then confirm and fund with no party or KYC step, booked as quoted. Pre-fill (prefillAvailable, prefilledParties) is not checked." },
  3: { coverage: "automated", note: "A two-year quarterly-payout deposit is booked; its payout schedule has eight lines that recompute by the normative rules and its maturity amount is the principal." },
  4: { coverage: "needs-feature", note: "Maturity processing and auto-renewal (child deposit with parentDepositId) are not modelled." },
  5: { coverage: "needs-feature", note: "Withdrawals are previewed but not executed: servicing_request_create is acknowledged and held (P-12), not carried out." },
  6: { coverage: "partial", needsClock: true, note: "The quote expires (test clock), confirm is refused with FD-PRODUCT-0007 and the application moves to QUOTE_EXPIRED; a re-quote carries previousQuoteId. Re-binding the same application to the new quote is not modelled." },
  7: { coverage: "partial", note: "Create, kyc_initiate, then application_resume with the resumeToken alone returns the same application (id, version, state), a nextAction that is an x-fd-action, and refuses another token. KYC_PENDING itself is not modelled (kyc_initiate is accepted), and that the app resumes on another device is internal to the app." },
  8: { coverage: "needs-feature", note: "Document review and on_action_required (RESUBMIT_DOCUMENT) are not modelled." },
  9: { coverage: "needs-feature", note: "Issuer-hosted KYC and its server leg (on_kyc_status) are not modelled." },
  10: { coverage: "needs-feature", note: "Payment failure on the rails is not modelled: the workbench realises every accepted payment (P-4)." },
  11: { coverage: "needs-feature", note: "VKYC windows, REFUND_PENDING and on_refund_status are not modelled." },
  12: { coverage: "investor-app", note: "Redelivering on_deposit_booked is easy; that the app keeps one deposit, one row and one notification is internal to the app." },
  13: { coverage: "needs-feature", note: "Lifecycle events (INTEREST_PAYOUT_FAILED) are not modelled." },
  14: { coverage: "needs-feature", note: "Lifecycle events (MATURITY_DUE with a substitute scheme) are not modelled." },
  15: { coverage: "automated", note: "A servicing request type the scheme does not declare is refused with a PARTICIPANT class error (FD-PARTICIPANT-0003)." },
  16: { coverage: "needs-feature", note: "A reserved enum value (e.g. servicing type LIEN_MARK) is refused today as not declared (PARTICIPANT); the scenario wants ELIGIBILITY or PRODUCT. To settle with the working group." },
  17: { coverage: "automated", note: "A body changed after signing is refused with FD-PROTOCOL-9103." },
  18: { coverage: "automated", note: "A message past timestamp + ttl is refused with FD-PROTOCOL-9105." },
  19: { coverage: "automated", note: "eligibility_check with no consent, and with a consent for another purpose, is refused with a CONSENT class error and changes nothing; with an ELIGIBILITY_CHECK consent naming the issuer it is answered." },
  20: { coverage: "needs-feature", note: "Booking terms are fixed by the quote in the workbench, so a booking at another rate cannot be attempted through the protocol yet." },
  21: { coverage: "automated", note: "A minor nominee without an appointee is accepted, or refused with FD-PROTOCOL-0017 at /message/nominees/1 where the scheme declares appointeeForMinorNominee REQUIRED." },
  22: { coverage: "automated", note: "The spec's minor-with-appointee nomination is accepted; on_deposit_booked marks the minor isMinor and lists the appointee with actsFor." },
  23: { coverage: "automated", note: "Five nominees are refused by the schema (maxItems 4) with a fieldPath, and nothing is recorded: never truncated." },
  24: { coverage: "automated", note: "A SUCCESSIVE nomination carrying allocations is refused (the schema's FD-PROTOCOL-9102, or FD-PROTOCOL-0014) and nothing is recorded." },
  25: { coverage: "automated", note: "The spec's replacement nomination (three nominees, a minor with an appointee) completes the NOMINEE_UPDATE; on_servicing_request carries nomineeAcknowledgement with each share, isMinor and the appointee." },
  26: { coverage: "needs-feature", note: "Withdrawals are previewed but not executed." },
  27: { coverage: "needs-feature", note: "Withdrawals are not executed, so a request citing an expired preview cannot be refused yet." },
  28: { coverage: "partial", note: "Below the minimum is refused with FD-SERVICING-0007 at /message/amount. A remainder below the minimum cannot be reached under this scheme: its 50 % cap always leaves at least half." },
  29: { coverage: "needs-feature", note: "The spec's non-cumulative example deposit (FD-EXBANK-0000915577) is not pre-loaded." },
  30: { coverage: "needs-feature", note: "No NBFC-D scheme fixture, no emergency withdrawal route." },
  31: { coverage: "needs-feature", note: "Withdrawals are not executed." },
  32: { coverage: "needs-feature", note: "Withdrawals are not executed." },
  33: { coverage: "needs-feature", note: "Withdrawals are not executed (REBOOKED closure and successor deposit)." },
  34: { coverage: "partial", needsClock: true, note: "The quote expires between review and confirm (test clock); a confirm decided on the old version is refused with FD-PROTOCOL-0011 and error.reference holds the current version; the app re-reads and re-quotes. Confirming the same application on the new quote is not modelled." },
  35: { coverage: "automated", note: "Re-sending the same signed confirm returns the original answer, with one callback and no stale-state error." },
  36: { coverage: "automated", note: "Confirm, and later pay, with the digest of a replaced quote: FD-PRODUCT-0011 each time." },
  37: { coverage: "automated", note: "A second party_submit with a different PAN: FD-PROTOCOL-0012 with a fieldPath; the established value stands." },
  38: { coverage: "investor-app", note: "Out-of-order callbacks can be sent; that the app keeps the highest version is internal to the app." },
  39: { coverage: "automated", note: "party_submit carrying a NOMINEE party is refused by the schema." },
  40: { coverage: "automated", note: "A nomination authenticated by a method outside authenticationMethodsAccepted is refused with FD-PROTOCOL-0019 at /message/capture/authenticationMethod, and nothing is recorded." },
  41: { coverage: "needs-feature", note: "The issuer does not validate nominee and holder residency yet." },
  42: { coverage: "automated", note: "A NOMINEE_UPDATE with the opt-out completes, and nomineeAcknowledgement carries the noNomineeDeclaration, not a nominee list." },
  43: { coverage: "needs-feature", note: "No NBFC-D scheme fixture with a lock-in." },
  44: { coverage: "needs-feature", note: "Maturity instructions and instructionChangeableUntil are not modelled." },
  45: { coverage: "automated", note: "NOMINEE_UPDATE and DOCUMENT_REQUEST previews answer previewApplicable: false with no figures." },
  46: { coverage: "automated", note: "Every code the issuer returned during the run is in the catalogue, with the class and reason the catalogue gives it." },
  47: { coverage: "automated", note: "A dotted action (quote.request) is refused with a PROTOCOL class error." },
  48: { coverage: "automated", note: "version 0.1.4-draft is refused; 0.1.4 is accepted." },
  49: { coverage: "automated", note: "http:// in bap_uri, and in bpp_uri, is refused." },
  50: { coverage: "automated", note: "bpp_id and bpp_uri left out of a quote_request, or one without the other, is refused; left out of discovery_schemes_query it is accepted." },
  51: { coverage: "automated", note: "POST /applications/{id}/confirm carrying application_cancel is refused (FD-PROTOCOL-9104) and nothing changes." },
  52: { coverage: "automated", note: "Another investor app reading the application or deposit, or previewing a withdrawal on it, is refused (FD-PARTICIPANT-9102) and never shown the object." },
  53: { coverage: "automated", note: "An accepted ASYNC request: HTTP 202, ACK, the received context echoed exactly, no fdEnvelope and no business data." },
  54: { coverage: "automated", note: "A rejected SYNC preview: HTTP 200 with a NACK carrying the FD Error, not a 4xx." },
  55: { coverage: "out-of-scope", note: "Needs the ONDC gateway (phase 10)." },
  56: { coverage: "automated", note: "grievance_update sent by an issuer is refused: an action without on_ comes from the investor app." },
  57: { coverage: "needs-feature", note: "Grievances are raised, held and updated (P-6), but the issuer never resolves one (on_grievance_status RESOLVED) or acts on the investor app's acceptance." },
  58: { coverage: "automated", note: "sla_escalation is delivered to the issuer's subscriber_url and receipted." },
  59: { coverage: "needs-feature", note: "kyc_status_read answers from the issuer's records (P-10), but VKYC sequencing after a HELD standing (on_kyc_status, ActionRequired COMPLETE_VKYC) is not modelled." },
  60: { coverage: "partial", note: "A body over 8 MiB is refused with FD-PROTOCOL-9110. Sending a document by url with urlExpiresAt, and the gateway's 413, are not exercised." },
};

/**
 * What a playable scenario needs of the issuer under test, for the certification plan:
 *   groups      the action groups it exercises (all must be declared)
 *   servicing   servicing request types it sends (all must be in servicingActionsSupported)
 *   etb         it needs etbCheckSupported (eligibility_check is sent only where declared)
 *   ownIssuer   why it runs only against the workbench's own issuer: it moves the business
 *               clock, it uses the spec's worked deposit and the scheme's figures, or it reads the
 *               scheme's declared nomination rules from the index, which lists only that issuer
 * Derived from the actions each scenario sends (see scenarios.ts). A catalogue test checks every
 * playable scenario has an entry.
 */
export interface ScenarioNeeds {
  groups: string[];
  servicing?: string[];
  etb?: boolean;
  ownIssuer?: "clock" | "worked deposit" | "declared nomination";
}
export const SCENARIO_NEEDS: Record<number, ScenarioNeeds> = {
  1: { groups: ["BOOKING"] },
  2: { groups: ["BOOKING"], etb: true },
  3: { groups: ["BOOKING"] },
  6: { groups: ["BOOKING"], ownIssuer: "clock" },
  7: { groups: ["BOOKING"] },
  15: { groups: ["SERVICING"], ownIssuer: "worked deposit" },
  17: { groups: ["BOOKING"] },
  18: { groups: ["BOOKING"] },
  19: { groups: ["BOOKING"], etb: true },
  21: { groups: ["BOOKING"], ownIssuer: "declared nomination" },
  22: { groups: ["BOOKING"], ownIssuer: "declared nomination" },
  23: { groups: ["BOOKING"] },
  24: { groups: ["BOOKING"] },
  25: { groups: ["BOOKING", "SERVICING"], servicing: ["NOMINEE_UPDATE"], ownIssuer: "declared nomination" },
  28: { groups: ["SERVICING"], servicing: ["PARTIAL_WITHDRAWAL"], ownIssuer: "worked deposit" },
  34: { groups: ["BOOKING"], ownIssuer: "clock" },
  35: { groups: ["BOOKING"] },
  36: { groups: ["BOOKING"] },
  37: { groups: ["BOOKING"] },
  39: { groups: ["BOOKING"] },
  40: { groups: ["BOOKING"], ownIssuer: "declared nomination" },
  42: { groups: ["BOOKING", "SERVICING"], servicing: ["NOMINEE_UPDATE"] },
  45: { groups: ["SERVICING"], servicing: ["NOMINEE_UPDATE", "DOCUMENT_REQUEST"], ownIssuer: "worked deposit" },
  46: { groups: [] },
  47: { groups: ["BOOKING"] },
  48: { groups: ["BOOKING"] },
  49: { groups: ["BOOKING"] },
  50: { groups: ["BOOKING"] },
  51: { groups: ["BOOKING"] },
  52: { groups: ["BOOKING", "SERVICING"] },
  53: { groups: ["BOOKING"] },
  54: { groups: ["SERVICING"], servicing: ["PARTIAL_WITHDRAWAL"], ownIssuer: "worked deposit" },
  56: { groups: ["BOOKING", "GRIEVANCE"] },
  58: { groups: ["GRIEVANCE"] },
  60: { groups: ["BOOKING"] },
};

const SOURCE = new URL("../../../upstream/scenarios.json", import.meta.url);

export function loadCatalogue(): ScenarioInfo[] {
  const list = JSON.parse(readFileSync(SOURCE, "utf8")) as { number: number; section: string; text: string }[];
  if (list.length !== 60) throw new Error(`expected 60 scenarios, found ${list.length}`);
  return list.map((s) => {
    const c = COVERAGE[s.number];
    if (!c) throw new Error(`scenario ${s.number} has no coverage entry`);
    return { number: s.number, section: s.section, text: s.text, ...c };
  });
}

/** How many scenarios fall under each coverage label. */
export function coverageCounts(list = loadCatalogue()): Record<Coverage, number> {
  const out: Record<Coverage, number> = { automated: 0, partial: 0, "needs-feature": 0, "investor-app": 0, "out-of-scope": 0 };
  for (const s of list) out[s.coverage]++;
  return out;
}
