/**
 * The certification plan: what a participant must show, derived from its capability
 * declaration. Every item is one of
 *
 *   required    must be met in a finished run (or waived) for a VALID certificate
 *   when-seen   checked whenever it happens, never required: the workbench cannot cause it
 *   excluded    not part of this participant's certificate, with the reason
 *
 * The rules, and why:
 *
 * Actions (every action the role sends or receives, in the declared action groups):
 *   - An issuer's requests and their callbacks are required: the workbench sends the requests.
 *   - An issuer's webhooks are event-driven (KYC status, an action required, a refund, a
 *     lifecycle event, a grievance status, an SLA escalation): the protocol gives the workbench no
 *     way to cause one, so they are when-seen. Except on_payment_status and on_deposit_booked,
 *     which follow every realised payment, and so are required.
 *   - An investor app's requests and the callbacks it receives are required: the app's tester
 *     drives them against the workbench.
 *   - Webhooks to an investor app are required, as the workbench sends them, but only those it
 *     declares in capabilities.webhooksSupported when it declares that list ("counterparties ...
 *     must not send actions outside the declaration"); a participant that declares nothing is
 *     bound by the spec as written, so then all of them.
 *   - sla_escalation from an investor app is event-driven too: when-seen.
 *
 * Scenarios (an issuer only; they play the investor app against it): each playable scenario
 * whose action groups are declared, whose servicing types are supported and, for the
 * existing-customer check, where etbCheckSupported is declared. A scenario that moves the
 * business clock, or uses the spec's worked deposit, runs only against the workbench's own
 * issuer and is excluded, saying so.
 *
 * The investor-app conformance pack (an investor app only): IA-1 to IA-7, sent as the first
 * webhook the app is required to receive.
 */
import type { Route } from "@ondc-fd/fd-routes";
import type { ScenarioInfo, ScenarioNeeds } from "@ondc-fd/fd-scenarios";
import { PACK_WEBHOOKS } from "@ondc-fd/fd-scenarios";
import type { CertifiedRole, Declaration, JsonObject } from "./declaration.ts";

export type Requirement = "required" | "when-seen" | "excluded";

export interface PlanItem {
  /** `action:<action>`, `scenario:<n>` or `pack:<IA-n>`. */
  id: string;
  kind: "action" | "scenario" | "pack";
  requirement: Requirement;
  note: string;
}

export interface Plan {
  participant: string;
  role: CertifiedRole;
  declarationVersion: string;
  actionGroups: string[];
  /** For an investor app: the webhook the pack sends, or null when the app is required to receive none. */
  packWebhook: string | null;
  items: PlanItem[];
}

/** Issuer webhooks that follow every realised payment. */
const AFTER_PAYMENT = new Set(["on_payment_status", "on_deposit_booked"]);
export const PACK_CHECKS = ["IA-1", "IA-2", "IA-3", "IA-4", "IA-5", "IA-6", "IA-7"];

export function buildPlan(d: Declaration, role: CertifiedRole, routes: Route[], catalogue: ScenarioInfo[], needs: Record<number, ScenarioNeeds>): Plan {
  const groups = [...new Set(d.actionGroups)].sort();
  const caps: JsonObject = d.capabilities ?? {};
  const webhooksDeclared = Array.isArray(caps["webhooksSupported"]) ? new Set(caps["webhooksSupported"] as string[]) : undefined;
  const items: PlanItem[] = [];

  for (const r of [...routes].sort((a, b) => a.action.localeCompare(b.action))) {
    if (r.sender !== role && r.receiver !== role) continue;
    const id = `action:${r.action}`;
    if (!groups.includes(r.actionGroup)) {
      items.push({ id, kind: "action", requirement: "excluded", note: `in ${r.actionGroup}, which is not declared` });
      continue;
    }
    const sends = r.sender === role;
    if (role === "DEPOSIT_ISSUER") {
      if (r.kind === "webhook" && sends && !AFTER_PAYMENT.has(r.action)) items.push({ id, kind: "action", requirement: "when-seen", note: "event-driven webhook: the workbench cannot cause it; checked whenever it is sent" });
      else items.push({ id, kind: "action", requirement: "required", note: sends ? (r.kind === "webhook" ? "follows every realised payment" : "the answer to a request the workbench sends") : "the workbench sends it" });
    } else if (r.kind === "webhook" && !sends) {
      if (webhooksDeclared && !webhooksDeclared.has(r.action)) items.push({ id, kind: "action", requirement: "excluded", note: "not in capabilities.webhooksSupported: the workbench must not send it" });
      else items.push({ id, kind: "action", requirement: "required", note: "the workbench sends it; the app must receipt it" });
    } else if (r.kind === "webhook" && sends) {
      items.push({ id, kind: "action", requirement: "when-seen", note: "event-driven webhook: the workbench cannot cause it; checked whenever it is sent" });
    } else {
      items.push({ id, kind: "action", requirement: "required", note: sends ? "the app sends it, driven by its tester" : "the answer to a request the app sends" });
    }
  }

  if (role === "DEPOSIT_ISSUER") {
    const supported = Array.isArray(caps["servicingActionsSupported"]) ? new Set(caps["servicingActionsSupported"] as string[]) : undefined;
    for (const s of catalogue) {
      const n = needs[s.number];
      if (!n) continue; // not playable: the catalogue says why
      const id = `scenario:${s.number}`;
      const missing = n.groups.filter((g) => !groups.includes(g));
      const unsupported = supported ? (n.servicing ?? []).filter((t) => !supported.has(t)) : [];
      let excluded: string | undefined;
      if (missing.length > 0) excluded = `needs ${missing.join(" and ")}, not declared`;
      else if (unsupported.length > 0) excluded = `sends ${unsupported.join(" and ")}, not in servicingActionsSupported`;
      else if (n.etb && caps["etbCheckSupported"] !== true) excluded = "needs etbCheckSupported, not declared";
      else if (n.ownIssuer === "clock") excluded = "moves the business clock: runs only against the workbench's own issuer";
      else if (n.ownIssuer === "worked deposit") excluded = "uses the spec's worked deposit and scheme figures: runs only against the workbench's own issuer";
      else if (n.ownIssuer === "declared nomination") excluded = "reads the scheme's declared nomination rules from the index, which lists only the workbench's own issuer";
      if (excluded) items.push({ id, kind: "scenario", requirement: "excluded", note: excluded });
      else items.push({ id, kind: "scenario", requirement: "required", note: s.coverage === "partial" ? `partial: ${s.note}` : s.note });
    }
  }

  let packWebhook: string | null = null;
  if (role === "INVESTOR_APP") {
    const required = new Set(items.filter((i) => i.kind === "action" && i.requirement === "required").map((i) => i.id.slice("action:".length)));
    packWebhook = PACK_WEBHOOKS.find((w) => required.has(w)) ?? null;
    for (const c of PACK_CHECKS) {
      items.push({ id: `pack:${c}`, kind: "pack", requirement: "required", note: packWebhook ? `sent as ${packWebhook}` : "the app is required to receive no webhook the pack can send" });
    }
  }

  return { participant: d.subscriberId, role, declarationVersion: d.declarationVersion, actionGroups: groups, packWebhook, items };
}
