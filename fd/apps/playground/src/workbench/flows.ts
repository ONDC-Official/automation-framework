/**
 * The FD flows, in the Beckn workbench's `Flow` format (what the config service serves for a
 * Beckn domain at /ui/flow), so the website's flow-testing screen shows and runs them unchanged.
 *
 * Steps come from the route table: an action's owner is its sender (INVESTOR_APP is the BAP,
 * DEPOSIT_ISSUER the BPP), and an ASYNC operation is followed by its `on_*` callback. The order
 * is the workbench's coverage journey (`runSweep` in fd-scenarios), split by the spec's action
 * groups; it adds no action of its own. Event-driven webhooks the workbench cannot cause
 * (on_kyc_status, on_action_required, on_application_state_change, on_refund_status,
 * on_lifecycle_event, on_grievance_status, on_sla_escalation) are in no flow, as in the sweep.
 */
import type { Route } from "@ondc-fd/fd-routes";

export const FD_DOMAIN = "ONDC:FIS14:FD";
export const FD_VERSION = "0.1.4";
export const FD_USECASE = "FIXED DEPOSIT";

export interface SequenceStep {
  key: string;
  type: string;
  unsolicited: boolean;
  description?: string;
  pair: string | null;
  owner: "BAP" | "BPP";
  expect?: boolean;
  label?: string;
}

export interface Flow {
  id: string;
  title?: string;
  description: string;
  sequence: SequenceStep[];
  extraSequence: SequenceStep[];
}

/** A step key, the action it is, and (for consent_grant) the purpose it grants. */
type Plan = [key: string, action: string, label?: string];

const FLOWS: { id: string; title: string; description: string; steps: Plan[] }[] = [
  {
    id: "fd_booking",
    title: "Booking",
    description: "Quote, consents, application, eligibility, parties, KYC, funding account, nominee, confirm, payment, and the deposit booked.",
    steps: [
      ["quote_request", "quote_request"],
      ["quote_read", "quote_read"],
      ["consent_grant_eligibility", "consent_grant", "consent: ELIGIBILITY_CHECK"],
      ["consent_grant_kyc", "consent_grant", "consent: KYC"],
      ["consent_grant_booking", "consent_grant", "consent: DEPOSIT_BOOKING"],
      ["application_create", "application_create"],
      ["application_read", "application_read"],
      ["application_resume", "application_resume"],
      ["eligibility_check", "eligibility_check"],
      ["party_submit", "party_submit"],
      ["kyc_initiate", "kyc_initiate"],
      ["kyc_assertion_submit", "kyc_assertion_submit"],
      ["account_link", "account_link"],
      ["nominee_register", "nominee_register"],
      ["kyc_status_read", "kyc_status_read"],
      ["application_confirm", "application_confirm"],
      ["payment_instruct", "payment_instruct"],
      ["on_payment_status", "on_payment_status"],
      ["on_deposit_booked", "on_deposit_booked"],
      ["payment_read", "payment_read"],
      ["payment_report", "payment_report"],
    ],
  },
  {
    id: "fd_application_cancel",
    title: "Application cancel",
    description: "A quote and an application, then the application cancelled.",
    steps: [
      ["quote_request", "quote_request"],
      ["application_create", "application_create"],
      ["application_cancel", "application_cancel"],
    ],
  },
  {
    id: "fd_servicing",
    title: "Servicing",
    description: "The booked deposit: read, accrued interest, events, portfolio, a premature withdrawal previewed and requested, then the booking consent withdrawn. Run Booking first in this session.",
    steps: [
      ["deposit_read", "deposit_read"],
      ["deposit_accrual_read", "deposit_accrual_read"],
      ["deposit_events_read", "deposit_events_read"],
      ["consent_grant_servicing", "consent_grant", "consent: SERVICING"],
      ["portfolio_query", "portfolio_query"],
      ["servicing_request_preview", "servicing_request_preview"],
      ["servicing_request_create", "servicing_request_create"],
      ["servicing_request_read", "servicing_request_read"],
      ["consent_withdraw", "consent_withdraw"],
    ],
  },
  {
    id: "fd_documents",
    title: "Documents",
    description: "The booked deposit's documents listed and one read. Run Booking first in this session.",
    steps: [
      ["document_list", "document_list"],
      ["document_read", "document_read"],
    ],
  },
  {
    id: "fd_grievance",
    title: "Grievance",
    description: "A grievance raised about the booked deposit, read, updated, and escalated. Run Booking first in this session.",
    steps: [
      ["grievance_raise", "grievance_raise"],
      ["grievance_read", "grievance_read"],
      ["grievance_update", "grievance_update"],
      ["sla_escalation", "sla_escalation"],
    ],
  },
];

const ownerOf = (r: Route): "BAP" | "BPP" => (r.sender === "DEPOSIT_ISSUER" ? "BPP" : "BAP");

/** The FD flows in the Beckn `Flow` format, from the route table. */
export function fdFlows(routes: Route[]): Flow[] {
  const byAction = new Map(routes.map((r) => [r.action, r]));
  return FLOWS.map((f) => {
    const sequence: SequenceStep[] = [];
    for (const [key, action, label] of f.steps) {
      const r = byAction.get(action);
      if (!r) throw new Error(`flow ${f.id}: ${action} is not in the route table`);
      const callback = r.callback ? byAction.get(r.callback) : undefined;
      // As in Beckn flows, only the first step expects the participant to start the flow.
      sequence.push({ key, type: action, owner: ownerOf(r), unsolicited: false, pair: callback ? `${key}__${callback.action}` : null, ...(sequence.length === 0 ? { expect: true } : {}), ...(label ? { label } : {}), description: r.mode === "SYNC" ? "answered in the HTTP response" : r.kind === "webhook" ? "webhook" : "acknowledged, then answered by its callback" });
      if (callback) sequence.push({ key: `${key}__${callback.action}`, type: callback.action, owner: ownerOf(callback), unsolicited: false, pair: key, description: `callback to ${action}` });
    }
    return { id: f.id, title: f.title, description: f.description, sequence, extraSequence: [] };
  });
}

/** What the config service's /ui/senario lists for FD. */
export const fdScenarioEntry = () => ({ key: FD_DOMAIN, version: [{ key: FD_VERSION, usecase: [FD_USECASE], usecaseStatus: [] }] });
