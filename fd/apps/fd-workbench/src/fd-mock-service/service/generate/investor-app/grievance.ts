/** GRIEVANCE: grievances on the application or deposit, and the investor app's SLA escalation webhook. */
import type { JsonObject } from "@ondc-fd/fd-transport";
import { istTimestamp } from "@ondc-fd/fd-signing";
import { obj } from "../../../../utils/json.ts";
import type { Builder } from "../build-context.ts";
import { newId } from "../build-context.ts";

export const grievance: Record<string, Builder> = {
  grievance_raise({ t, c, k, sim, m, needApp }) {
    const body = sim.compose("grievance_raise");
    const g = obj(m(body)["grievance"]);
    c.grievanceId = newId("GRV");
    const onDeposit = c.depositId !== undefined;
    if (!onDeposit) needApp();
    Object.assign(g, { grievanceId: c.grievanceId, raisedAgainst: t.issuer.subscriberId, raisedBy: t.edge.identity("INVESTOR_APP").subscriberId, raisedAt: istTimestamp(), state: "RAISED", subjectType: onDeposit ? "DEPOSIT" : "APPLICATION", subjectRef: onDeposit ? c.depositId : c.applicationId, journeyStage: onDeposit ? "SERVICING" : String(g["journeyStage"]) });
    delete g["subjectStateHistory"];
    return k.send("grievance_raise", body);
  },
  grievance_read: ({ k, needGrievance }) => k.send("grievance_read", {}, { params: { grievanceId: needGrievance() } }),
  grievance_update({ k, sim, needGrievance }) {
    const grievanceId = needGrievance();
    return k.send("grievance_update", sim.compose("grievance_update", { grievanceId }), { params: { grievanceId } });
  },

  // The investor app's own webhook: an issuer past its SLA.
  sla_escalation({ c, k, sim, m, step, needApp }) {
    const a = c.application ?? {};
    if (typeof a["slaDeadline"] !== "string" || typeof a["obligedParty"] !== "string") throw new Error(`${step.key}: the application has no SLA deadline to escalate`);
    const body = sim.compose("sla_escalation");
    for (const key of Object.keys(m(body))) delete m(body)[key];
    Object.assign(m(body), { subjectRef: needApp(), subjectType: "APPLICATION", state: String(a["state"]), obligedParty: String(a["obligedParty"]), slaDeadline: String(a["slaDeadline"]), breachedAt: istTimestamp(), escalationLevel: 1 });
    (body["fdEnvelope"] as JsonObject)["correlation"] = { applicationId: needApp(), quoteId: String(c.quote?.["quoteId"]), applicationVersion: c.version };
    return k.send("sla_escalation", body);
  },
};
