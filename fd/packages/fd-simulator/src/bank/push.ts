/** Issuer-initiated webhooks a scripted flow names, built when the flow reaches them (P-14, P-15). */
import { randomUUID } from "node:crypto";
import type { JsonObject, OutboundPlan } from "@ondc-fd/fd-edge";
import { accrue, daysBetween, formatDate, Ratio } from "@ondc-fd/fd-engine";
import { istTimestamp } from "@ondc-fd/fd-wire";
import { VKYC_WINDOW_MS, addBusinessDays, clone, firstParty, money, stagesOtherThan } from "./support.ts";
import type { BankState } from "./state.ts";
import type { BankModules } from "./modules.ts";

export class Push {
  readonly s: BankState;
  readonly m: BankModules;
  constructor(s: BankState, m: BankModules) {
    this.s = s;
    this.m = m;
  }

  /**
   * The issuer-initiated step `action` on a scripted application, as its state calls for it.
   * Returns the webhook(s) to send, or how long to wait first (a window that has not lapsed).
   */
  push(applicationId: string, action: string): { plans: OutboundPlan[] } | { waitMs: number } {
    const rec = this.s.apps.get(applicationId);
    if (!rec) throw new Error(`no application ${applicationId}`);
    const app = rec.application;
    const state = String(app["state"]);
    const now = this.s.now();
    const refuse = (): never => {
      throw new Error(`${action} does not follow from application ${applicationId} in ${state}`);
    };
    switch (action) {
      case "on_kyc_status": {
        if (state !== "KYC_PENDING") refuse();
        const assertion: JsonObject = {
          assertionId: `KYC-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
          partyId: firstParty(app),
          method: "ISSUER_HOSTED",
          performedBy: this.s.opts.identity.subscriberId,
          performedAt: istTimestamp(now),
          status: "COMPLETED",
          validUntil: istTimestamp(new Date(now.getTime() + 10 * 365 * 86_400_000)),
          acceptedByIssuer: true,
          isVkyc: false,
          evidenceRefs: [`KYC-SESSION-${randomUUID().slice(0, 8).toUpperCase()}`],
        };
        this.m.applications.advance(rec, (a) => {
          a["state"] = "KYC_COMPLETE";
          a["obligedParty"] = "N-01 INVESTOR_APP";
          delete a["slaDeadline"];
          a["kycAssertions"] = [...(Array.isArray(a["kycAssertions"]) ? (a["kycAssertions"] as JsonObject[]) : []), assertion];
        });
        return {
          plans: [
            this.m.applications.webhook(rec, "on_kyc_status", (m) => {
              m["kycAssertion"] = clone(assertion);
              delete m["actionRequired"];
              delete m["error"];
            }),
          ],
        };
      }
      case "on_action_required": {
        let entry: JsonObject;
        if (state === "KYC_PENDING") {
          // KYC review: a document to resubmit (scenario 8).
          const t = this.s.opts.templates.templates["on_action_required"]!.request!.body as JsonObject;
          entry = { ...clone<JsonObject>(((t["message"] as JsonObject)["actionRequired"] as JsonObject[])[0]), deadline: istTimestamp(new Date(now.getTime() + 24 * 3_600_000)), obligedParty: "A-01 investor", reference: `DOC-WB-${randomUUID().slice(0, 8).toUpperCase()}` };
          this.m.applications.advance(rec, (a) => {
            a["state"] = "ACTION_REQUIRED";
            a["obligedParty"] = "A-01 investor";
            a["slaDeadline"] = entry["deadline"] as string;
            a["actionRequired"] = [clone(entry)];
          });
        } else if (state === "VERIFICATION_PENDING") {
          // The VKYC stage after funding (scenarios 11 and 101).
          entry = {
            actionType: "COMPLETE_VKYC",
            description: "Complete the video KYC on the issuer's hosted flow before the deadline; otherwise the funds are refunded to the source account.",
            obligedParty: "A-01 investor",
            deadline: String(app["slaDeadline"]),
            reference: `VKYC-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
            actionUrl: `${this.s.opts.identity.uri.replace(/\/+$/, "")}/vkyc/${applicationId}`,
          };
          this.m.applications.advance(rec, (a) => {
            a["actionRequired"] = [clone(entry)];
          });
        } else return refuse();
        return { plans: [this.m.applications.webhook(rec, "on_action_required", (m) => (m["actionRequired"] = [clone(entry)]))] };
      }
      case "on_application_state_change": {
        if (state === "FUNDED") {
          this.m.applications.advance(rec, (a) => {
            a["state"] = "VERIFICATION_PENDING";
            a["obligedParty"] = "A-01 investor";
            a["slaDeadline"] = istTimestamp(new Date(now.getTime() + (this.s.opts.vkycWindowMs ?? VKYC_WINDOW_MS)));
            // While VERIFICATION_PENDING the application carries its VKYC stage: the investor owes the next move.
            a["stageStatus"] = [...stagesOtherThan(a, "VKYC"), { stage: "VKYC", partyId: firstParty(a), status: "PENDING", obligedParty: "A-01 investor", mode: "ISSUER_HOSTED", updatedAt: istTimestamp(now) }];
          });
        } else if (state === "VERIFICATION_PENDING") {
          const wait = Date.parse(String(app["slaDeadline"])) - now.getTime();
          if (wait > 0) return { waitMs: wait };
          // The VKYC window lapsed: the funds go back (refund trigger VKYC_WINDOW_LAPSED).
          this.m.applications.advance(rec, (a) => {
            a["state"] = "REFUND_PENDING";
            a["obligedParty"] = "N-02 DEPOSIT_ISSUER";
            // The issuer owes the refund, by the refund's own deadline (T+1 for a lapse), not the lapsed window's.
            a["slaDeadline"] = istTimestamp(addBusinessDays(now, 1));
            delete a["actionRequired"];
            a["stageStatus"] = [...stagesOtherThan(a, "VKYC"), { stage: "VKYC", partyId: firstParty(a), status: "EXPIRED", updatedAt: istTimestamp(now) }];
          });
          this.m.applications.raiseRefund(rec, "VKYC_WINDOW_LAPSED", 1);
        } else return refuse();
        return { plans: [this.m.applications.webhook(rec, "on_application_state_change", () => {})] };
      }
      case "on_refund_status": {
        const refund = rec.refunds.at(-1);
        if (!refund) return refuse();
        if (refund["state"] === "PENDING") {
          refund["state"] = "INITIATED";
          refund["initiatedAt"] = istTimestamp(now);
        } else if (refund["state"] === "INITIATED") {
          refund["state"] = "COMPLETED";
          refund["completedAt"] = istTimestamp(now);
          refund["providerReference"] = `UTR-WB-${randomUUID().slice(0, 10).toUpperCase()}`;
          this.m.applications.advance(rec, (a) => {
            a["state"] = "REFUNDED";
            delete a["obligedParty"];
            delete a["slaDeadline"];
          });
        } else return refuse();
        return { plans: [this.m.applications.webhook(rec, "on_refund_status", (m) => (m["refund"] = clone(refund)))] };
      }
      case "on_payment_status":
        if (rec.paymentInstruction?.["state"] !== "PENDING") refuse();
        return { plans: [this.m.applications.realise(rec)] };
      case "on_deposit_booked":
        if (state !== "FUNDED") refuse();
        return { plans: [this.m.applications.bookedWebhook(rec)] };
      case "on_lifecycle_event": {
        // P-15: an INTEREST_ACCRUED event on the booked deposit, computed to today (never before its value date).
        const dep = typeof app["depositId"] === "string" ? this.s.deposits.get(app["depositId"]) : undefined;
        if (!dep) refuse();
        const basis = this.m.deposits.depositBasis(dep!.deposit);
        const today = this.s.today();
        const on = daysBetween(today, basis.valueDate) > 0 ? basis.valueDate : today;
        const gross = accrue(basis, on).interest;
        const event: JsonObject = {
          eventId: `EVT-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
          depositId: dep!.deposit["depositId"] as string,
          eventType: "INTEREST_ACCRUED",
          eventDate: formatDate(on),
          valueDate: formatDate(on),
          emittedAt: istTimestamp(now),
          amounts: { gross: money(gross), tds: money(Ratio.ZERO), net: money(gross) },
          state: String(dep!.deposit["state"]),
        };
        dep!.events.push(clone(event));
        const plan = this.m.applications.webhook(rec, "on_lifecycle_event", (m) => {
          for (const k of Object.keys(m)) delete m[k];
          m["event"] = clone(event);
        });
        (plan.body["fdEnvelope"] as JsonObject)["correlation"] = { depositId: event["depositId"] as string, eventId: event["eventId"] as string };
        return { plans: [plan] };
      }
      case "on_grievance_status": {
        // P-15: the issuer works the latest grievance on this application or its deposit, one state per update:
        // ACKNOWLEDGED → IN_PROGRESS → RESOLVED.
        const refs = new Set([applicationId, ...(typeof app["depositId"] === "string" ? [app["depositId"]] : [])]);
        const g = [...this.s.grievances.values()].filter((x) => x.holder === rec.holder && refs.has(String(x.grievance["subjectRef"]))).at(-1);
        if (!g) refuse();
        const grievance = g!.grievance;
        if (grievance["state"] === "ACKNOWLEDGED" || grievance["state"] === "RAISED") {
          grievance["state"] = "IN_PROGRESS";
          grievance["obligedParty"] = "N-02 DEPOSIT_ISSUER";
        } else if (grievance["state"] === "IN_PROGRESS") {
          grievance["state"] = "RESOLVED";
          grievance["obligedParty"] = "A-01 investor";
          grievance["resolution"] = { outcome: "NO_ACTION_REQUIRED", resolvedAt: istTimestamp(now), description: "Reviewed by the workbench issuer: the application and its funds are as recorded; nothing to remedy." };
        } else refuse();
        const plan = this.m.applications.webhook(rec, "on_grievance_status", (m) => {
          for (const k of Object.keys(m)) delete m[k];
          m["grievance"] = clone(grievance);
        });
        (plan.body["fdEnvelope"] as JsonObject)["correlation"] = { applicationId, grievanceId: grievance["grievanceId"] as string };
        return { plans: [plan] };
      }
      case "on_sla_escalation": {
        // P-15: the application sits in a non-terminal state past its slaDeadline; sent once the deadline passes.
        if (typeof app["slaDeadline"] !== "string" || typeof app["obligedParty"] !== "string") refuse();
        const wait = Date.parse(String(app["slaDeadline"])) - now.getTime();
        if (wait > 0) return { waitMs: wait };
        const plan = this.m.applications.webhook(rec, "on_sla_escalation", (m) => {
          for (const k of Object.keys(m)) delete m[k];
          Object.assign(m, { subjectRef: applicationId, subjectType: "APPLICATION", state, obligedParty: String(app["obligedParty"]), slaDeadline: String(app["slaDeadline"]), breachedAt: istTimestamp(now), escalationLevel: 1 });
        });
        return { plans: [plan] };
      }
      default:
        throw new Error(`the issuer does not initiate ${action}`);
    }
  }
}
