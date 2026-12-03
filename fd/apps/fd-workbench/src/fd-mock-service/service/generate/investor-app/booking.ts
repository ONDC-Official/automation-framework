/** BOOKING: quotes, consents, the application and its steps up to payment, sent to the issuer. */
import type { JsonObject } from "@ondc-fd/fd-transport";
import { istTimestamp } from "@ondc-fd/fd-signing";
import { obj } from "../../../../utils/json.ts";
import type { Builder } from "../build-context.ts";
import { newId, PAN } from "../build-context.ts";

/** The consents every journey needs. */
const PURPOSES = ["ELIGIBILITY_CHECK", "KYC", "DEPOSIT_BOOKING"];
/** Actions that need a consent beyond the journey's own; consent_grant grants it when the flow has one. */
const EXTRA_CONSENTS: Record<string, string> = { portfolio_query: "SERVICING" };

/** A request on the application that needs nothing beyond its version and quote digest. */
const plain: Builder = ({ step, guarded }) => guarded(step.type);

export const booking: Record<string, Builder> = {
  // ── quotes ──
  async quote_request({ c, d, k, step }) {
    if (d.userInputs?.requote) {
      const was = c.quote;
      if (!was) throw new Error(`${step.key}: no quote to replace`);
      const r = await k.quote((msg) => Object.assign(msg, { previousQuoteId: was["quoteId"], ...(c.applicationId ? { applicationId: c.applicationId } : {}) }));
      c.previousQuote = was;
      c.quote = r.quote;
      return r.exchange;
    }
    const r = await k.quote();
    // The flow's quote is its first; later plain quotes are answer-time samples (scenario 103).
    c.quote ??= r.quote;
    return r.exchange;
  },
  quote_read: ({ c, k }) => k.send("quote_read", {}, { params: { quoteId: String(c.quote?.["quoteId"]) } }),

  // ── consents ──
  consent_grant({ t, c, k, sim, m, flow }) {
    // The consents the journey needs, granted to the issuer under one application id, before the application exists.
    c.applicationId ??= newId("APP");
    const body = sim.compose("consent_grant");
    const templates = m(body)["consents"] as JsonObject[];
    const at = Date.now();
    const purposes = [...PURPOSES, ...new Set((flow?.sequence ?? []).flatMap((s) => (EXTRA_CONSENTS[s.type] ? [EXTRA_CONSENTS[s.type]!] : [])))];
    m(body)["consents"] = purposes.map((purpose) => {
      const consentId = newId("CNS");
      c.consents[purpose] = consentId;
      const tpl = structuredClone(templates.find((x) => x["purpose"] === purpose) ?? templates[0]!);
      return Object.assign(tpl, { consentId, applicationId: c.applicationId, purpose, grantedTo: t.issuer.subscriberId, dataFiduciary: t.issuer.subscriberId, capturedBy: t.edge.identity("INVESTOR_APP").subscriberId, capturedAt: istTimestamp(new Date(at - 60_000)), validFrom: istTimestamp(new Date(at - 60_000)), validUntil: istTimestamp(new Date(at + 3_600_000)) });
    });
    (body["fdEnvelope"] as JsonObject)["correlation"] = { applicationId: c.applicationId };
    return k.send("consent_grant", body);
  },
  consent_withdraw({ c, d, k, sim, step }) {
    const purpose = d.userInputs?.purpose ?? "DEPOSIT_BOOKING";
    const id = c.consents[purpose];
    if (!id) throw new Error(`${step.key}: no ${purpose} consent in this flow`);
    return k.send("consent_withdraw", sim.compose("consent_withdraw", { consentId: id }), { params: { consentId: id } });
  },

  // ── the application ──
  application_create({ c, k, sim, m, step }) {
    if (!c.quote) throw new Error(`${step.key}: no quote yet`);
    const applicationId = (c.applicationId ??= newId("APP"));
    const body = sim.compose("application_create", { applicationId, quoteId: String(c.quote["quoteId"]) });
    const app = obj(m(body)["application"]);
    app["depositTerms"] = { ...obj(app["depositTerms"]), principal: structuredClone(c.quote["requestedAmount"]!), tenure: structuredClone(c.quote["tenure"]!), payoutFrequency: c.quote["payoutFrequency"]! };
    c.version = 1;
    return k.send("application_create", body);
  },
  application_read: ({ k, needApp }) => k.send("application_read", {}, { params: { applicationId: needApp() } }),
  application_resume({ c, k, sim, m, step, needApp }) {
    const token = c.application?.["resumeToken"];
    if (typeof token !== "string") throw new Error(`${step.key}: the issuer has stated no resume token for this application`);
    const applicationId = needApp();
    const body = sim.compose("application_resume", { applicationId });
    m(body)["resumeToken"] = token;
    return k.send("application_resume", body, { params: { applicationId } });
  },
  eligibility_check: ({ c, guarded }) => guarded("eligibility_check", (msg) => Object.assign(msg, { consentId: c.consents["ELIGIBILITY_CHECK"], identifiers: [{ type: "PAN", value: PAN }] })),
  party_submit: ({ c, d, guarded }) =>
    guarded("party_submit", (msg) => {
      if (d.userInputs?.isCorrection) msg["isCorrection"] = true;
      const pan = ((obj((msg["parties"] as JsonObject[] | undefined)?.[0])["identifiers"] as JsonObject[] | undefined) ?? []).find((x) => obj(x)["type"] === "PAN")?.["value"];
      if (typeof pan === "string") c.pan ??= pan;
    }),
  application_confirm({ c, d, step, guarded }) {
    if (d.staleVersion) return guarded("application_confirm", () => {}, c.quote!, Math.max(1, c.version - 1));
    if (d.wrongDigest) {
      if (!c.previousQuote) throw new Error(`${step.key}: no replaced quote`);
      return guarded("application_confirm", () => {}, c.previousQuote);
    }
    return guarded("application_confirm");
  },
  nominee_register: plain,
  application_cancel: plain,

  // ── KYC ──
  kyc_initiate: plain,
  kyc_assertion_submit: plain,
  kyc_status_read({ t, c, k, sim, m }) {
    const body = sim.compose("kyc_status_read");
    Object.assign(m(body), { consentId: c.consents["KYC"], identifiers: [{ type: "PAN", value: PAN }] });
    return k.send("kyc_status_read", body, { params: { issuerSubscriberId: t.issuer.subscriberId } });
  },

  // ── payment ──
  account_link: plain,
  payment_instruct: plain,
  payment_report: plain,
  payment_read: ({ k, needApp }) => k.send("payment_read", {}, { params: { applicationId: needApp() } }),
};
