/** SERVICING: the booked deposit (portfolio, reads, servicing requests), sent to the issuer. */
import { istTimestamp } from "@ondc-fd/fd-signing";
import { obj } from "../../../../utils/json.ts";
import type { Builder } from "../build-context.ts";
import { newId } from "../build-context.ts";

/** A read of the booked deposit. */
const depositRead: Builder = ({ step, k, needDeposit }) => k.send(step.type, {}, { params: { depositId: needDeposit() } });

export const servicing: Record<string, Builder> = {
  portfolio_query({ c, k, sim, m, step, partyPan }) {
    const body = sim.compose("portfolio_query");
    const consentId = c.consents["SERVICING"];
    if (!consentId) throw new Error(`${step.key}: no SERVICING consent in this flow`);
    Object.assign(m(body), { consentId, identifiers: [{ type: "PAN", value: partyPan() }] });
    return k.send("portfolio_query", body);
  },
  deposit_read: depositRead,
  deposit_accrual_read: depositRead,
  deposit_events_read: depositRead,
  servicing_request_preview({ c, k, step, needDeposit }) {
    // Halfway through the deposit's life: a premature full withdrawal, as the scenarios preview it.
    const d = c.deposit ?? {};
    const from = Date.parse(`${String(d["valueDate"])}T00:00:00Z`);
    const to = Date.parse(`${String(d["maturityDate"])}T00:00:00Z`);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new Error(`${step.key}: the booked deposit has no value and maturity dates`);
    const date = new Date(from + Math.floor((to - from) / 86_400_000 / 2) * 86_400_000).toISOString().slice(0, 10);
    return k.preview(needDeposit(), { requestType: "PREMATURE_FULL_WITHDRAWAL", requestedEffectiveDate: date });
  },
  servicing_request_create({ c, k, sim, m, needDeposit }) {
    const depositId = needDeposit();
    const body = sim.compose("servicing_request_create", { depositId });
    c.servicingRequestId = newId("SRQ");
    Object.assign(obj(m(body)["servicingRequest"]), { depositId, servicingRequestId: c.servicingRequestId, requestedAt: istTimestamp() });
    return k.send("servicing_request_create", body, { params: { depositId } });
  },
  servicing_request_read({ c, k, step }) {
    if (!c.servicingRequestId) throw new Error(`${step.key}: no servicing request in this flow yet`);
    return k.send("servicing_request_read", {}, { params: { servicingRequestId: c.servicingRequestId } });
  },
};
