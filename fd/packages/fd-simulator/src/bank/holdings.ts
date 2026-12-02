/** Everything else the bank holds and answers only for (P-6, P-8..P-10, P-12): quotes, consents, resume, KYC standing, payments, portfolio, events, documents, servicing requests and grievances. */
import type { InboundMessage, InboundOutcome, JsonObject } from "@ondc-fd/fd-edge";
import { istTimestamp } from "@ondc-fd/fd-wire";
import { clone, isObj, panList } from "./support.ts";
import type { DepositRecord } from "./support.ts";
import type { BankState } from "./state.ts";
import type { BankModules } from "./modules.ts";

export class Holdings {
  readonly s: BankState;
  readonly m: BankModules;
  constructor(s: BankState, m: BankModules) {
    this.s = s;
    this.m = m;
  }

  quoteRead(msg: InboundMessage): InboundOutcome {
    const id = msg.params["quoteId"] ?? "";
    const q = this.s.quotes.get(id);
    if (!q) return this.s.unknown("quote", id);
    if (q.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `quote ${id} was not issued to ${msg.signer.subscriberId}` };
    return this.s.answer("quote_read", { quote: clone(q.quote) }, { quoteId: id });
  }

  /** consent_grant (SYNC): registers consents naming this issuer. */
  consentGrant(msg: InboundMessage): InboundOutcome {
    const list = ((msg.body!["message"] as JsonObject)["consents"] as JsonObject[]) ?? [];
    for (let i = 0; i < list.length; i++) {
      const c = list[i]!;
      if (c["grantedTo"] !== this.s.opts.identity.subscriberId) {
        return { kind: "nack", code: "FD-CONSENT-9001", message: `consent ${String(c["consentId"])} names ${String(c["grantedTo"])}, not this issuer (${this.s.opts.identity.subscriberId})`, fieldPath: `/message/consents/${i}/grantedTo` };
      }
      if (c["state"] !== "GRANTED") return { kind: "nack", code: "FD-CONSENT-9001", message: `consent ${String(c["consentId"])} is ${String(c["state"])}; only a GRANTED consent can be registered`, fieldPath: `/message/consents/${i}/state` };
      const held = this.s.consents.get(String(c["consentId"]));
      if (held && held.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `consent ${String(c["consentId"])} was registered by another investor app` };
    }
    for (const c of list) this.s.consents.set(String(c["consentId"]), { consent: clone(c), holder: msg.signer.subscriberId });
    return this.s.answer("consent_grant", { consents: list.map((c) => clone<JsonObject>(this.s.consents.get(String(c["consentId"]))!.consent)) }, {});
  }

  /** consent_withdraw (ASYNC): stops processing under the consent, per its declared consequences. */
  consentWithdraw(msg: InboundMessage): InboundOutcome {
    const id = msg.params["consentId"] ?? "";
    const rec = this.s.consents.get(id);
    if (!rec) return this.s.unknown("consent", id);
    if (rec.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `consent ${id} was registered by another investor app` };
    rec.consent["state"] = "WITHDRAWN";
    const OUTCOME: Record<string, string> = { PROCESSING_STOPS: "PROCESSING_STOPPED", DATA_PURGED: "PURGED", CANNOT_BE_UNWOUND: "CANNOT_BE_UNWOUND", RETAINED_UNDER_OBLIGATION: "RETAINED_UNDER_OBLIGATION" };
    const declared = (rec.consent["withdrawalConsequences"] as JsonObject[] | undefined) ?? [];
    const consequences = ((rec.consent["dataCategories"] as string[]) ?? []).map((cat) => {
      const d = declared.find((x) => x["dataCategory"] === cat);
      const outcome = d ? (OUTCOME[String(d["consequence"])] ?? "PROCESSING_STOPPED") : "PROCESSING_STOPPED";
      return { dataCategory: cat, outcome, ...(outcome === "CANNOT_BE_UNWOUND" || outcome === "RETAINED_UNDER_OBLIGATION" ? { regulatoryBasis: String(d?.["explanation"] ?? "as disclosed at capture") } : {}) } as JsonObject;
    });
    return this.s.reply(msg, { consent: clone(rec.consent), consequences }, {});
  }

  /** application_resume (SYNC): the application and the next action (P-9). */
  resume(msg: InboundMessage): InboundOutcome {
    const id = msg.params["applicationId"] ?? "";
    const rec = this.s.apps.get(id);
    if (!rec) return this.s.unknown("application", id);
    const foreign = this.s.notHolder(msg, rec.holder, `application ${id}`);
    if (foreign) return foreign;
    const token = (msg.body!["message"] as JsonObject)["resumeToken"];
    if (token !== rec.application["resumeToken"]) return this.s.unknown("application with that resume token for", id, "/message/resumeToken");
    const state = String(rec.application["state"]);
    const quoteStillValid = this.s.now().getTime() <= Date.parse(String(rec.quote["validTill"]));
    const etb = (this.s.scheme["capabilities"] as JsonObject)["etbCheckSupported"] === true && !isObj(rec.application["eligibility"]);
    const next: Record<string, string> = {
      DRAFT: "application_create",
      QUOTED: etb ? "eligibility_check" : "party_submit",
      PARTY_PENDING: "party_submit",
      CONSENT_PENDING: "consent_grant",
      KYC_PENDING: "kyc_initiate",
      KYC_COMPLETE: "application_confirm",
      FUNDING_PENDING: "payment_instruct",
      QUOTE_EXPIRED: "quote_request",
      BOOKED: "deposit_read",
    };
    const terminal = ["BOOKED", "REJECTED", "CANCELLED", "REFUNDED", "ABANDONED"].includes(state);
    const application = clone<JsonObject>(rec.application);
    // An expired quote: the spec names RE_QUOTE as the required action; the application keeps its id.
    const requote = !quoteStillValid && !terminal;
    if (requote) {
      const actions = Array.isArray(application["actionRequired"]) ? (application["actionRequired"] as JsonObject[]) : [];
      actions.push({ actionType: "RE_QUOTE", description: "The quote has expired. Request a new quote; this application keeps its parties, consents and KYC.", obligedParty: "N-01 INVESTOR_APP", deadline: String(application["expiresAt"] ?? rec.quote["validTill"]), reference: String(rec.quote["quoteId"]) });
      application["actionRequired"] = actions;
    }
    return this.s.answer(
      "application_resume",
      { application, nextAction: requote ? "quote_request" : (next[state] ?? "application_read"), quoteStillValid },
      { applicationId: id, quoteId: rec.application["quoteId"] as string, applicationVersion: rec.application["version"] as number },
    );
  }

  /** kyc_status_read (SYNC): the investor's standing with this issuer, from its own records (P-10). */
  kycStatus(msg: InboundMessage): InboundOutcome {
    if (msg.params["issuerSubscriberId"] !== this.s.opts.identity.subscriberId) {
      return { kind: "nack", code: "FD-PROTOCOL-9107", message: `the path names issuer ${String(msg.params["issuerSubscriberId"])}; this is ${this.s.opts.identity.subscriberId}` };
    }
    const m = msg.body!["message"] as JsonObject;
    const refused = this.s.consentRefusal(msg, String(m["consentId"] ?? ""), ["KYC", "ELIGIBILITY_CHECK"]);
    if (refused) return { kind: "nack", code: refused.code, message: refused.message, ...(refused.fieldPath ? { fieldPath: refused.fieldPath } : {}) };
    const held = panList(m["identifiers"]).some((p) => this.s.knownPans.has(p));
    const caps = this.s.scheme["capabilities"] as JsonObject;
    const standing: JsonObject = held
      ? { issuerSubscriberId: this.s.opts.identity.subscriberId, kycRecord: "HELD", status: "COMPLETED", method: "ISSUER_HOSTED", reKycDue: false, vkycSequencing: caps["vkycSequencing"] as string, prefillAvailable: true, determinedAt: istTimestamp(this.s.now()) }
      : { issuerSubscriberId: this.s.opts.identity.subscriberId, kycRecord: "NOT_HELD", vkycSequencing: caps["vkycSequencing"] as string, prefillAvailable: false, determinedAt: istTimestamp(this.s.now()) };
    return this.s.answer("kyc_status_read", { kycStanding: standing }, {});
  }

  /** payment_read (SYNC GET): the instruction as the issuer holds it, and every refund raised against the application. */
  paymentRead(msg: InboundMessage): InboundOutcome {
    const id = msg.params["applicationId"] ?? "";
    const rec = this.s.apps.get(id);
    if (!rec) return this.s.unknown("application", id);
    const foreign = this.s.notHolder(msg, rec.holder, `application ${id}`);
    if (foreign) return foreign;
    if (!rec.paymentInstruction) return this.s.unknown("payment instruction on application", id);
    const pi = clone<JsonObject>(rec.paymentInstruction);
    if (["FUNDED", "BOOKED"].includes(String(rec.application["state"]))) pi["state"] = "REALISED";
    return this.s.answer("payment_read", { paymentInstruction: pi, refunds: clone(rec.refunds) }, { applicationId: id, applicationVersion: rec.application["version"] as number });
  }

  /** portfolio_query (SYNC): the caller's deposits here, for the PANs named, under a SERVICING consent. */
  portfolio(msg: InboundMessage): InboundOutcome {
    const m = msg.body!["message"] as JsonObject;
    const refused = this.s.consentRefusal(msg, String(m["consentId"] ?? ""), ["SERVICING"]);
    if (refused) return { kind: "nack", code: refused.code, message: refused.message, ...(refused.fieldPath ? { fieldPath: refused.fieldPath } : {}) };
    const pans = new Set(panList(m["identifiers"]));
    const states = Array.isArray(m["states"]) ? (m["states"] as string[]) : undefined;
    const all = [...this.s.deposits.values()].filter((d) => (d.holder === undefined || d.holder === msg.signer.subscriberId) && d.pans.some((p) => pans.has(p)) && (!states || states.includes(String(d.deposit["state"]))));
    const page = isObj(m["page"]) ? (m["page"] as JsonObject) : {};
    const size = Number(page["pageSize"] ?? 25);
    const number = Number(page["pageNumber"] ?? 1);
    const deposits = all.slice((number - 1) * size, number * size).map((d) => clone<JsonObject>(d.deposit));
    return this.s.answer("portfolio_query", { deposits, totalCount: all.length }, {});
  }

  heldDeposit(msg: InboundMessage): { rec: DepositRecord } | { refuse: InboundOutcome } {
    const id = msg.params["depositId"] ?? "";
    const rec = this.s.deposits.get(id);
    if (!rec) return { refuse: this.s.unknown("deposit", id) };
    const foreign = this.s.notHolder(msg, rec.holder, `deposit ${id}`);
    return foreign ? { refuse: foreign } : { rec };
  }

  /** deposit_events_read (SYNC GET): the events this issuer emitted on the deposit, oldest first. */
  events(msg: InboundMessage): InboundOutcome {
    const h = this.heldDeposit(msg);
    if ("refuse" in h) return h.refuse;
    const since = msg.query["since"] ? Date.parse(msg.query["since"]) : undefined;
    const types = msg.query["eventTypes"] ? msg.query["eventTypes"].split(",") : undefined;
    const now = this.s.now().getTime();
    const events = h.rec.events.filter((e) => Date.parse(String(e["emittedAt"] ?? e["eventDate"])) <= now && (since === undefined || Date.parse(String(e["emittedAt"] ?? e["eventDate"])) >= since) && (!types || types.includes(String(e["eventType"]))));
    return this.s.answer("deposit_events_read", { events: clone(events) }, { depositId: h.rec.deposit["depositId"] as string });
  }

  documentList(msg: InboundMessage): InboundOutcome {
    const h = this.heldDeposit(msg);
    if ("refuse" in h) return h.refuse;
    const type = msg.query["type"];
    const fy = msg.query["financialYear"];
    const now = this.s.now().getTime();
    const docs = h.rec.documents.filter((d) => Date.parse(String(d["issuedAt"])) <= now && (!type || d["type"] === type) && (!fy || String(d["name"] ?? "").includes(fy) || d["financialYear"] === fy));
    return this.s.answer("document_list", { documents: clone(docs) }, { depositId: h.rec.deposit["depositId"] as string });
  }

  documentRead(msg: InboundMessage): InboundOutcome {
    const id = msg.params["documentId"] ?? "";
    for (const rec of this.s.deposits.values()) {
      const doc = rec.documents.find((d) => d["documentId"] === id && Date.parse(String(d["issuedAt"])) <= this.s.now().getTime());
      if (!doc) continue;
      const foreign = this.s.notHolder(msg, rec.holder, `document ${id}`);
      if (foreign) return foreign;
      return this.s.answer("document_read", { document: clone(doc) }, { depositId: rec.deposit["depositId"] as string });
    }
    return this.s.unknown("document", id);
  }

  /** servicing_request_create (ASYNC): acknowledged and held (P-12). */
  servicingCreate(msg: InboundMessage): InboundOutcome {
    const h = this.heldDeposit(msg);
    if ("refuse" in h) return h.refuse;
    const depositId = String(h.rec.deposit["depositId"]);
    const req = clone<JsonObject>((msg.body!["message"] as JsonObject)["servicingRequest"]);
    const id = String(req["servicingRequestId"]);
    const held = this.s.servicing.get(id);
    if (held && held.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `servicing request ${id} is held through another investor app` };
    if (req["depositId"] !== depositId) return { kind: "nack", code: "FD-PROTOCOL-0012", message: `the request names deposit ${String(req["depositId"])}, but the path names ${depositId}`, fieldPath: "/message/servicingRequest/depositId" };
    const corr = { depositId, servicingRequestId: id };
    const withdrawal = ["PREMATURE_FULL_WITHDRAWAL", "PARTIAL_WITHDRAWAL"];
    if (withdrawal.includes(String(req["requestType"]))) {
      const inFlight = [...this.s.servicing.values()].find((x) => x.depositId === depositId && x.request["servicingRequestId"] !== id && withdrawal.includes(String(x.request["requestType"])) && !["COMPLETED", "REJECTED", "CANCELLED"].includes(String(x.request["state"])));
      if (inFlight) {
        const rejected = { ...req, state: "REJECTED", resolvedAt: istTimestamp(this.s.now()), rejection: this.s.error({ code: "FD-SERVICING-0004", message: `${String(inFlight.request["servicingRequestId"])}, a withdrawal on this deposit, is still in progress`, reference: String(inFlight.request["servicingRequestId"]) }) };
        return this.s.reply(msg, { servicingRequest: rejected }, corr);
      }
    }
    const now = istTimestamp(this.s.now());
    const acknowledged: JsonObject = { ...req, state: "ACKNOWLEDGED", obligedParty: "N-02 DEPOSIT_ISSUER", acknowledgedAt: now };
    this.s.servicing.set(id, { request: acknowledged, depositId, ...(h.rec.holder ? { holder: h.rec.holder } : { holder: msg.signer.subscriberId }) });
    return this.s.reply(msg, { servicingRequest: clone(acknowledged) }, corr);
  }

  servicingRead(msg: InboundMessage): InboundOutcome {
    const id = msg.params["servicingRequestId"] ?? "";
    const rec = this.s.servicing.get(id);
    if (!rec) return this.s.unknown("servicing request", id);
    const foreign = this.s.notHolder(msg, rec.holder, `servicing request ${id}`);
    if (foreign) return foreign;
    return this.s.answer("servicing_request_read", { servicingRequest: clone(rec.request) }, { depositId: rec.depositId, servicingRequestId: id });
  }

  /** Whether the caller holds the grievance's subject. */
  subjectHeld(msg: InboundMessage, type: string, ref: string): boolean {
    const me = msg.signer.subscriberId;
    if (type === "APPLICATION") return this.s.apps.get(ref)?.holder === me;
    if (type === "DEPOSIT") {
      const d = this.s.deposits.get(ref);
      return d !== undefined && (d.holder === undefined || d.holder === me);
    }
    if (type === "SERVICING_REQUEST") {
      const r = this.s.servicing.get(ref);
      return r !== undefined && (r.holder === undefined || r.holder === me);
    }
    return false;
  }

  grievanceRaise(msg: InboundMessage): InboundOutcome {
    const g = clone<JsonObject>((msg.body!["message"] as JsonObject)["grievance"]);
    const id = String(g["grievanceId"]);
    if (g["raisedAgainst"] !== this.s.opts.identity.subscriberId) {
      return { kind: "nack", code: "FD-PROTOCOL-9107", message: `the grievance is raised against ${String(g["raisedAgainst"])}, not this issuer`, fieldPath: "/message/grievance/raisedAgainst" };
    }
    if (!this.subjectHeld(msg, String(g["subjectType"]), String(g["subjectRef"]))) return this.s.unknown(String(g["subjectType"]).toLowerCase().replace("_", " "), String(g["subjectRef"]), "/message/grievance/subjectRef");
    const held = this.s.grievances.get(id);
    if (held && held.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `grievance ${id} was raised by another investor app` };
    const acknowledged: JsonObject = { ...g, state: "ACKNOWLEDGED", obligedParty: "N-02 DEPOSIT_ISSUER" };
    this.s.grievances.set(id, { grievance: acknowledged, holder: msg.signer.subscriberId });
    return this.s.reply(msg, { grievance: clone(acknowledged) }, { grievanceId: id });
  }

  grievanceRead(msg: InboundMessage): InboundOutcome {
    const id = msg.params["grievanceId"] ?? "";
    const rec = this.s.grievances.get(id);
    if (!rec) return this.s.unknown("grievance", id);
    if (rec.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `grievance ${id} was raised by another investor app` };
    return this.s.answer("grievance_read", { grievance: clone(rec.grievance) }, { grievanceId: id });
  }

  grievanceUpdate(msg: InboundMessage): InboundOutcome {
    const id = msg.params["grievanceId"] ?? "";
    const rec = this.s.grievances.get(id);
    if (!rec) return this.s.unknown("grievance", id);
    if (rec.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `grievance ${id} was raised by another investor app` };
    rec.grievance["state"] = String((msg.body!["message"] as JsonObject)["state"]);
    return this.s.reply(msg, { grievance: clone(rec.grievance) }, { grievanceId: id });
  }
}
