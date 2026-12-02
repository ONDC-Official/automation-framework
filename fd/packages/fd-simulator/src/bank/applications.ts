/** The application lifecycle: create, the version guard and every guarded action, payment, booking, refunds, re-quotes, and scripted transactions (P-4, P-13, P-14). */
import { randomUUID } from "node:crypto";
import type { InboundMessage, InboundOutcome, JsonObject, OutboundPlan } from "@ondc-fd/fd-edge";
import type { PayoutFrequency } from "@ondc-fd/fd-engine";
import { accrue, addTenure, effectiveYield, formatDate, termsDigest } from "@ondc-fd/fd-engine";
import { istTimestamp } from "@ondc-fd/fd-wire";
import { personalize } from "../personalize.ts";
import { addBusinessDays, amountOf, clone, isObj, maskAccount, maskOf, money, panList, rateOf, sameJson, tenureOf } from "./support.ts";
import type { AppRecord, Err, Script } from "./support.ts";
import type { BankState } from "./state.ts";
import type { BankModules } from "./modules.ts";

export class Applications {
  readonly s: BankState;
  readonly m: BankModules;
  constructor(s: BankState, m: BankModules) {
    this.s = s;
    this.m = m;
  }

  callback(msg: InboundMessage, action: string, app: JsonObject, error?: JsonObject, extra: JsonObject = {}): OutboundPlan {
    const ctx = msg.body!["context"] as JsonObject;
    const body = personalize(this.s.opts.templates.templates[action]!.request!.body, { ids: { applicationId: String(app["applicationId"]) }, advanceVersion: false });
    const message = body["message"] as JsonObject;
    message["application"] = clone(app);
    for (const [k, v] of Object.entries(extra)) message[k] = v;
    if (error) message["error"] = error;
    else delete message["error"];
    const env = body["fdEnvelope"] as JsonObject;
    env["correlation"] = { applicationId: app["applicationId"] as string, quoteId: app["quoteId"] as string, applicationVersion: app["version"] as number };
    return {
      action,
      toUri: String(ctx["bap_uri"]),
      toSubscriberId: String(ctx["bap_id"]),
      body,
      inReplyTo: { messageId: String(ctx["message_id"]), transactionId: String(ctx["transaction_id"]), context: ctx },
      delayMs: this.s.opts.callbackDelayMs ?? 300,
    };
  }

  advance(rec: AppRecord, change: (a: JsonObject) => void): void {
    change(rec.application);
    rec.application["version"] = (rec.application["version"] as number) + 1;
  }

  /** application_create (ASYNC). */
  create(msg: InboundMessage): InboundOutcome {
    const submitted = (msg.body!["message"] as JsonObject)["application"] as JsonObject;
    const id = String(submitted["applicationId"]);
    const quoteId = String(submitted["quoteId"]);
    const ctx = msg.body!["context"] as JsonObject;
    const existing = this.s.apps.get(id);
    const reject = (e: Err) => ({ kind: "async" as const, followUps: [this.callback(msg, "on_application_create", { ...clone<JsonObject>(submitted), state: "REJECTED", version: existing ? (existing.application["version"] as number) : 1 }, this.s.error(e))] });
    if (existing) {
      const foreign = this.s.notHolder(msg, existing.holder, `application ${id}`);
      if (foreign) return foreign;
      if (existing.application["quoteId"] === quoteId && sameJson(existing.application["depositTerms"], submitted["depositTerms"])) {
        return { kind: "async", followUps: [this.callback(msg, "on_application_create", existing.application)] };
      }
      return reject({ code: "FD-PROTOCOL-9001", message: `application ${id} already exists with different content`, fieldPath: "/message/application/applicationId" });
    }
    const q = this.s.quotes.get(quoteId);
    if (!q) return reject({ code: "FD-PRODUCT-0007", message: `quote ${quoteId} is unknown to this issuer, or has expired`, fieldPath: "/message/application/quoteId", reference: quoteId });
    if (q.holder !== msg.signer.subscriberId) return { kind: "nack", code: "FD-PARTICIPANT-9102", message: `quote ${quoteId} was not issued to ${msg.signer.subscriberId}` };
    if (this.s.now().getTime() > Date.parse(String(q.quote["validTill"]))) {
      return reject({ code: "FD-PRODUCT-0007", message: `quote ${quoteId} expired at ${String(q.quote["validTill"])}`, reference: quoteId });
    }
    const mismatch = this.termsMismatch(submitted["depositTerms"] as JsonObject, q.quote, "/message/application/depositTerms");
    if (mismatch) return reject(mismatch);
    const application: JsonObject = {
      ...clone<JsonObject>(submitted),
      state: "QUOTED",
      version: 1,
      obligedParty: "A-01 investor",
      slaDeadline: String(q.quote["validTill"]),
      quoteDigest: clone(q.quote["termsDigest"]),
      issuerSubscriberId: this.s.opts.identity.subscriberId,
      expiresAt: String(q.quote["validTill"]),
      resumeToken: `RSM-${randomUUID().replace(/-/g, "").slice(0, 16)}`,
    };
    delete application["nomination"];
    delete application["noNomineeDeclaration"];
    const rec: AppRecord = { application, holder: msg.signer.subscriberId, quote: q.quote, investor: { subscriberId: String(ctx["bap_id"]), uri: String(ctx["bap_uri"]) }, transactionId: String(ctx["transaction_id"]), parties: new Map(), refunds: [] };
    for (const p of (submitted["parties"] as JsonObject[]) ?? []) rec.parties.set(String(p["partyId"]), clone(p));
    this.s.apps.set(id, rec);
    return { kind: "async", followUps: [this.callback(msg, "on_application_create", application)] };
  }

  /** Deposit terms established at quote time (FD-IDN-06): principal, tenure, payout frequency. */
  termsMismatch(terms: JsonObject, quote: JsonObject, base: string): Err | undefined {
    if (!amountOf(terms["principal"]).eq(amountOf(quote["requestedAmount"]))) {
      return { code: "FD-PROTOCOL-0012", message: `principal ${String((terms["principal"] as JsonObject)["amount"])} differs from the quote's ${String((quote["requestedAmount"] as JsonObject)["amount"])}`, fieldPath: `${base}/principal/amount` };
    }
    if (!sameJson(tenureOf(terms["tenure"]), tenureOf(quote["tenure"]))) return { code: "FD-PROTOCOL-0012", message: "tenure differs from the quote's", fieldPath: `${base}/tenure` };
    if (terms["payoutFrequency"] !== quote["payoutFrequency"]) return { code: "FD-PROTOCOL-0012", message: "payoutFrequency differs from the quote's", fieldPath: `${base}/payoutFrequency` };
    return undefined;
  }

  /**
   * Every version-guarded action, in the spec's order: (the edge has already replayed a repeated
   * message_id) → version → quote expiry → digest → terms. A stale version is rejected with
   * FD-PROTOCOL-0011 and changes nothing.
   */
  guarded(msg: InboundMessage): InboundOutcome | undefined {
    const action = msg.route.action;
    const cb = msg.route.callback!;
    const env = msg.body!["fdEnvelope"] as JsonObject;
    const corr = isObj(env["correlation"]) ? (env["correlation"] as JsonObject) : {};
    const id = msg.params["applicationId"] ?? String(corr["applicationId"] ?? "");
    const rec = this.s.apps.get(id);
    if (!rec) return this.s.unknown("application", id, msg.params["applicationId"] ? undefined : "/fdEnvelope/correlation/applicationId"); // P-6
    const foreign = this.s.notHolder(msg, rec.holder, `application ${id}`);
    if (foreign) return foreign;
    const app = rec.application;
    const m = msg.body!["message"] as JsonObject;
    const fail = (e: Err) => ({ kind: "async" as const, followUps: [this.callback(msg, cb, app, this.s.error(e))] });

    if (corr["applicationVersion"] !== app["version"]) {
      return fail({
        code: "FD-PROTOCOL-0011",
        message: `the request was decided against applicationVersion ${String(corr["applicationVersion"])}; the current version is ${String(app["version"])} (${String(app["state"])})`,
        reference: String(app["version"]),
        fieldPath: "/fdEnvelope/correlation/applicationVersion",
      });
    }
    if (["REJECTED", "CANCELLED", "BOOKED", "REFUNDED", "ABANDONED"].includes(String(app["state"]))) {
      return fail({ code: "FD-SERVICING-0011", message: `the application is ${String(app["state"])}` });
    }
    const quoteBound = action === "application_confirm" || action === "payment_instruct";
    if (quoteBound && this.s.now().getTime() > Date.parse(String(rec.quote["validTill"]))) {
      this.advance(rec, (a) => {
        rec.stateBeforeExpiry = String(a["state"]);
        a["state"] = "QUOTE_EXPIRED";
        a["obligedParty"] = "N-01 INVESTOR_APP";
      });
      return fail({ code: "FD-PRODUCT-0007", message: `the quote expired at ${String(rec.quote["validTill"])}`, reference: String(rec.quote["quoteId"]) });
    }
    if (quoteBound) {
      const digest = isObj(m["quoteDigest"]) ? (m["quoteDigest"] as JsonObject)["value"] : undefined;
      if (digest !== (app["quoteDigest"] as JsonObject)["value"]) {
        return fail({ code: "FD-PRODUCT-0011", message: "quoteDigest is not the digest of the application's current quote", fieldPath: "/message/quoteDigest", reference: String(app["quoteId"]) });
      }
    }

    switch (action) {
      case "application_confirm": {
        if (m["quoteId"] !== app["quoteId"]) return fail({ code: "FD-PROTOCOL-0012", message: `quoteId ${String(m["quoteId"])} is not the application's ${String(app["quoteId"])}`, fieldPath: "/message/quoteId" });
        const mismatch = this.termsMismatch(m["depositTerms"] as JsonObject, rec.quote, "/message/depositTerms");
        if (mismatch) return fail(mismatch);
        this.advance(rec, (a) => {
          a["state"] = "FUNDING_PENDING";
          a["obligedParty"] = "A-01 investor";
        });
        return { kind: "async", followUps: [this.callback(msg, cb, app)] };
      }
      case "payment_instruct": {
        const pi = clone<JsonObject>(m["paymentInstruction"] as JsonObject);
        if (!amountOf(pi["amount"]).eq(amountOf(rec.quote["requestedAmount"]))) {
          return fail({ code: "FD-PROTOCOL-0012", message: `the amount must equal the quoted principal ${String((rec.quote["requestedAmount"] as JsonObject)["amount"])} exactly`, fieldPath: "/message/paymentInstruction/amount/amount" });
        }
        pi["state"] = "PENDING";
        rec.paymentInstruction = pi;
        this.advance(rec, (a) => {
          a["paymentInstructionId"] = pi["paymentInstructionId"] as string;
        });
        // P-14: a scripted transaction's realisation and booking are the flow's own steps.
        if (this.s.scripts.has(rec.transactionId)) return { kind: "async", followUps: [this.callback(msg, cb, app, undefined, { paymentInstruction: clone(pi) })] };
        const plans = [this.callback(msg, cb, app, undefined, { paymentInstruction: clone(pi) }), ...this.realiseAndBook(rec)];
        return { kind: "async", followUps: plans };
      }
      case "party_submit": {
        const parties = (m["parties"] as JsonObject[]) ?? [];
        const correcting = m["isCorrection"] === true && app["state"] === "ACTION_REQUIRED";
        for (let i = 0; i < parties.length; i++) {
          const p = parties[i]!;
          const known = rec.parties.get(String(p["partyId"]));
          if (known && Array.isArray(known["identifiers"]) && Array.isArray(p["identifiers"])) {
            const ids = p["identifiers"] as JsonObject[];
            for (let j = 0; j < ids.length; j++) {
              const was = (known["identifiers"] as JsonObject[]).find((x) => x["type"] === ids[j]!["type"]);
              if (was && was["value"] !== undefined && ids[j]!["value"] !== undefined && was["value"] !== ids[j]!["value"]) {
                return fail({ code: "FD-PROTOCOL-0012", message: `${String(p["partyId"])}'s ${String(ids[j]!["type"])} was established when the party was first accepted; a different value was supplied`, fieldPath: `/message/parties/${i}/identifiers/${j}/value` });
              }
            }
          }
        }
        this.advance(rec, (a) => {
          for (const p of parties) rec.parties.set(String(p["partyId"]), clone(p));
          a["parties"] = [...rec.parties.values()].map((p) => {
            const shown = clone<JsonObject>(p);
            if (Array.isArray(shown["identifiers"])) {
              shown["identifiers"] = (shown["identifiers"] as JsonObject[]).map((x) => ({ type: x["type"] as string, maskedValue: maskOf(String(x["value"] ?? x["maskedValue"] ?? "")) }));
            }
            return shown;
          });
          if (isObj(m["fatcaCrsDeclaration"])) a["fatcaCrsDeclaration"] = clone(m["fatcaCrsDeclaration"]);
          if (correcting) {
            // The correction the action asked for: KYC resumes on the same application.
            a["state"] = "KYC_PENDING";
            a["obligedParty"] = "A-01 investor";
            delete a["actionRequired"];
          }
        });
        return { kind: "async", followUps: [this.callback(msg, cb, app)] };
      }
      case "nominee_register": {
        this.advance(rec, (a) => {
          if (isObj(m["noNomineeDeclaration"])) {
            rec.noNomineeDeclaration = clone(m["noNomineeDeclaration"]);
            delete rec.nomination;
            a["noNomineeDeclaration"] = clone(m["noNomineeDeclaration"]);
            delete a["nomination"];
          } else {
            rec.nomination = clone(m);
            delete rec.noNomineeDeclaration;
            a["nomination"] = clone(m);
            delete a["noNomineeDeclaration"];
          }
        });
        return { kind: "async", followUps: [this.callback(msg, cb, app)] };
      }
      case "application_cancel": {
        const realised = rec.paymentInstruction?.["state"] === "REALISED";
        this.advance(rec, (a) => {
          a["state"] = rec.paymentInstruction ? "REFUND_PENDING" : "CANCELLED";
          a["obligedParty"] = "N-02 DEPOSIT_ISSUER";
          // REFUND_PENDING: the issuer owes the refund, by the refund's own deadline (T+2 after an investor's cancellation).
          if (realised) a["slaDeadline"] = istTimestamp(addBusinessDays(this.s.now(), 2));
        });
        if (realised) this.raiseRefund(rec, "INVESTOR_CANCELLATION", 2);
        return { kind: "async", followUps: [this.callback(msg, cb, app)] };
      }
      case "eligibility_check": {
        // Gated: a GRANTED ELIGIBILITY_CHECK consent naming this issuer (x-fd-precondition).
        const refused = this.s.consentRefusal(msg, String(m["consentId"] ?? ""), ["ELIGIBILITY_CHECK"]);
        if (refused) return fail(refused);
        const pans = panList(m["identifiers"]);
        const known = pans.some((p) => this.s.knownPans.has(p)); // P-10
        const eligibility: JsonObject = { status: known ? "ETB_CONFIRMED" : "NTB_CONFIRMED", determinedAt: istTimestamp(this.s.now()), prefillAvailable: false };
        this.advance(rec, (a) => {
          a["eligibility"] = eligibility;
        });
        return { kind: "async", followUps: [this.callback(msg, cb, app, undefined, { eligibility: clone(eligibility) })] };
      }
      default: {
        // kyc_initiate, kyc_assertion_submit, account_link, payment_report:
        // accepted, and the version moves on — an accepted submission is a change.
        const script = this.s.scripts.get(rec.transactionId);
        this.advance(rec, (a) => {
          if (action === "account_link" && isObj(m["account"])) a["fundingAccount"] = maskAccount(m["account"] as JsonObject);
          if (action === "kyc_initiate" && script) {
            // P-14: the issuer-hosted KYC is pending until on_kyc_status.
            a["state"] = "KYC_PENDING";
            a["obligedParty"] = "A-01 investor";
          }
        });
        const plan = this.callback(msg, cb, app);
        if (action === "kyc_initiate" && script?.holdKycCallbackMs !== undefined) plan.delayMs = script.holdKycCallbackMs;
        return { kind: "async", followUps: [plan] };
      }
    }
  }

  /** P-4: realise the payment, then book the deposit, as webhooks to the investor app. */
  realiseAndBook(rec: AppRecord): OutboundPlan[] {
    const delay = this.s.opts.realisationDelayMs ?? 1000;
    const status = this.realise(rec, delay);
    const booked = this.bookedWebhook(rec);
    status.delayMs = delay;
    booked.delayMs = delay + 300;
    return [status, booked];
  }

  /** The payment realised: the application FUNDED, and its on_payment_status. */
  realise(rec: AppRecord, inMs = 0): OutboundPlan {
    const pi = rec.paymentInstruction!;
    pi["state"] = "REALISED";
    pi["realisedAt"] = istTimestamp(new Date(this.s.now().getTime() + inMs));
    this.advance(rec, (a) => {
      a["state"] = "FUNDED";
      a["obligedParty"] = "N-02 DEPOSIT_ISSUER";
    });
    return this.webhook(rec, "on_payment_status", (m) => {
      m["paymentInstruction"] = clone(pi);
      delete m["error"];
      delete m["reconciliation"];
    });
  }

  /** The deposit booked: the application BOOKED, and its on_deposit_booked. */
  bookedWebhook(rec: AppRecord): OutboundPlan {
    const deposit = this.book(rec);
    this.advance(rec, (a) => {
      a["state"] = "BOOKED";
      a["depositId"] = deposit["depositId"] as string;
      delete a["obligedParty"];
      delete a["slaDeadline"];
    });
    return this.webhook(rec, "on_deposit_booked", (m) => {
      m["deposit"] = deposit;
      m["nomineeAcknowledgement"] = this.acknowledgement(rec);
      delete m["receipt"];
    });
  }

  /** An issuer-initiated webhook on `rec` to its investor app, in the flow's transaction. */
  webhook(rec: AppRecord, action: string, fill: (m: JsonObject) => void): OutboundPlan {
    const app = rec.application;
    const body = personalize(this.s.opts.templates.templates[action]!.request!.body, { ids: { applicationId: String(app["applicationId"]) }, advanceVersion: false });
    const m = body["message"] as JsonObject;
    m["application"] = clone(app);
    fill(m);
    (body["fdEnvelope"] as JsonObject)["correlation"] = {
      applicationId: app["applicationId"] as string,
      quoteId: app["quoteId"] as string,
      ...(typeof app["depositId"] === "string" ? { depositId: app["depositId"] } : {}),
      applicationVersion: app["version"] as number,
    };
    (body["context"] as JsonObject)["transaction_id"] = rec.transactionId;
    return { action, toUri: rec.investor.uri, toSubscriberId: rec.investor.subscriberId, body, delayMs: 0 };
  }

  /** Marks a transaction as scripted: its issuer-initiated steps are sent by `push()`. */
  script(transactionId: string, script: Script = {}): void {
    this.s.scripts.set(transactionId, script);
  }

  /** The application a scripted transaction is about (the latest one created in it). */
  applicationIn(transactionId: string): string | undefined {
    let found: string | undefined;
    for (const [id, rec] of this.s.apps) if (rec.transactionId === transactionId) found = id;
    return found;
  }

  /** P-13: a re-quote of an application's current quote re-binds the application to it. */
  rebind(msg: InboundMessage, previousQuoteId: string, quote: JsonObject): void {
    const m = msg.body!["message"] as JsonObject;
    for (const [id, rec] of this.s.apps) {
      if (rec.application["quoteId"] !== previousQuoteId || rec.holder !== msg.signer.subscriberId) continue;
      if (typeof m["applicationId"] === "string" && m["applicationId"] !== id) continue;
      if (["REJECTED", "CANCELLED", "BOOKED", "REFUNDED", "ABANDONED"].includes(String(rec.application["state"]))) continue;
      ((a: JsonObject) => {
        a["quoteId"] = quote["quoteId"] as string;
        a["quoteDigest"] = clone(quote["termsDigest"]);
        a["depositTerms"] = { ...clone<JsonObject>(a["depositTerms"]), principal: clone(quote["requestedAmount"]), tenure: clone(quote["tenure"]), payoutFrequency: quote["payoutFrequency"]! };
        a["expiresAt"] = String(quote["validTill"]);
        if (a["state"] === "QUOTE_EXPIRED") {
          a["state"] = rec.stateBeforeExpiry ?? "QUOTED";
          a["obligedParty"] = "A-01 investor";
          a["slaDeadline"] = String(quote["validTill"]);
          delete rec.stateBeforeExpiry;
        }
      })(rec.application);
      rec.quote = quote;
    }
  }

  /** A scenario's quote expiry (scenario 6): the application's quote is past validTill from now on. */
  expireQuote(applicationId: string): void {
    const rec = this.s.apps.get(applicationId);
    if (!rec) throw new Error(`no application ${applicationId}`);
    const past = istTimestamp(new Date(this.s.now().getTime() - 1000));
    rec.quote = { ...rec.quote, validTill: past };
    const held = this.s.quotes.get(String(rec.quote["quoteId"]));
    if (held) held.quote = rec.quote;
  }

  /** A refund to the source account, owed by the issuer within `businessDays` (on_refund_status's triggers). */
  raiseRefund(rec: AppRecord, trigger: string, businessDays: number): void {
    const pi = rec.paymentInstruction!;
    const source = isObj(pi["sourceAccount"]) ? maskAccount(pi["sourceAccount"] as JsonObject) : isObj(rec.application["fundingAccount"]) ? clone<JsonObject>(rec.application["fundingAccount"]) : undefined;
    rec.refunds.push({
      refundId: `RFD-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
      applicationId: rec.application["applicationId"] as string,
      paymentInstructionId: pi["paymentInstructionId"] as string,
      trigger,
      amount: clone(pi["amount"]),
      ...(source ? { destinationAccount: source } : {}),
      state: "PENDING",
      obligedParty: "N-02 DEPOSIT_ISSUER",
      slaDeadline: istTimestamp(addBusinessDays(this.s.now(), businessDays)),
    });
  }

  acknowledgement(rec: AppRecord): JsonObject {
    const at = istTimestamp(this.s.now());
    if (rec.nomination) {
      const n = rec.nomination;
      return {
        acknowledged: true,
        acknowledgedAt: at,
        nomineeRegistrationReference: `NOM-WB-${randomUUID().slice(0, 8).toUpperCase()}`,
        mode: (n["mode"] as string) ?? "SIMULTANEOUS",
        nominees: ((n["nominees"] as JsonObject[]) ?? []).map((p) => ({
          partyId: p["partyId"] as string,
          name: p["name"] as string,
          ...(typeof p["nomineeAllocationPercent"] === "number" ? { allocationPercent: p["nomineeAllocationPercent"] } : {}),
          ...(typeof p["sequence"] === "number" ? { sequence: p["sequence"] } : {}),
          isMinor: p["entityClass"] === "INDIVIDUAL_MINOR",
        })),
      };
    }
    return { acknowledged: true, acknowledgedAt: at, ...(rec.noNomineeDeclaration ? { noNomineeDeclaration: clone(rec.noNomineeDeclaration) } : {}) };
  }

  /** The deposit, booked on the quote's value date at the quoted rate (P-1): the binding guarantee. */
  book(rec: AppRecord): JsonObject {
    const q = rec.quote;
    const qd = this.s.quotes.get(String(q["quoteId"]))!;
    const payout = String(q["payoutFrequency"]) as PayoutFrequency;
    const basis = this.m.pricing.schemeBasis(amountOf(q["requestedAmount"]), rateOf(q["interestRate"]), qd.valueDate, payout);
    const tenure = tenureOf(q["tenure"]);
    const maturity = addTenure(qd.valueDate, tenure.duration, tenure.unit);
    const acc = accrue(basis, maturity);
    const app = rec.application;
    const depositId = `FD-WB-${String(Date.now()).slice(-10)}`;
    const insurance = this.s.scheme["depositInsurance"] as JsonObject;
    const limit = insurance["coverageLimit"] ? amountOf(insurance["coverageLimit"]) : undefined;
    const covered = limit && basis.principal.cmp(limit) > 0 ? limit : basis.principal;
    const deposit: JsonObject = {
      depositId,
      issuerReferenceNumber: `WB/FD/${depositId.slice(-6)}`,
      applicationId: app["applicationId"] as string,
      quoteId: q["quoteId"] as string,
      quoteDigest: clone(q["termsDigest"]),
      schemeId: q["schemeId"] as string,
      rateCardId: q["rateCardId"] as string,
      issuerSubscriberId: this.s.opts.identity.subscriberId,
      state: "BOOKED",
      principal: money(basis.principal),
      rate: clone(q["interestRate"]),
      effectiveYield: clone(q["effectiveYield"]),
      tenure,
      compounding: clone(this.s.scheme["compounding"]),
      payoutFrequency: payout,
      bookingDate: formatDate(qd.valueDate),
      valueDate: formatDate(qd.valueDate),
      maturityDate: formatDate(maturity),
      maturityAmount: money(acc.balance),
      maturityInstruction: clone((app["depositTerms"] as JsonObject)["maturityInstruction"]),
      prematureWithdrawalTerms: clone(q["prematureWithdrawalTerms"]),
      ...(q["partialWithdrawalTerms"] ? { partialWithdrawalTerms: clone(q["partialWithdrawalTerms"]) } : {}),
      payoutSchedule: payout === "CUMULATIVE" ? [] : acc.lines.map((l) => ({ dueDate: formatDate(l.end), grossInterest: money(l.interest), status: "SCHEDULED" })),
      ...(isObj(app["fundingAccount"]) ? { linkedAccount: clone(app["fundingAccount"]) } : {}),
      ...(rec.nomination ? { nomination: clone(rec.nomination) } : rec.noNomineeDeclaration ? { noNomineeDeclaration: clone(rec.noNomineeDeclaration) } : {}),
      parties: clone(app["parties"]),
      insuranceCoverage: insurance["covered"]
        ? { covered: true, scheme: insurance["scheme"] as string, coverageLimit: clone(insurance["coverageLimit"]), coveredAmount: money(covered), uncoveredAmount: money(basis.principal.sub(covered)) }
        : { covered: false },
    };
    const pans = [...rec.parties.values()].flatMap((p) => panList(p["identifiers"]));
    for (const pan of pans) this.s.knownPans.add(pan); // P-10: a booked holder has done KYC with this issuer
    this.s.deposits.set(depositId, { deposit, holder: rec.holder, category: String(q["customerCategory"]), partialWithdrawals: 0, pans, documents: [], events: [] });
    return deposit;
  }

  /** application_read (SYNC GET): the ledger's application. */
  read(msg: InboundMessage): InboundOutcome | undefined {
    const rec = this.s.apps.get(msg.params["applicationId"] ?? "");
    if (!rec) return this.s.unknown("application", msg.params["applicationId"] ?? ""); // P-6
    const foreign = this.s.notHolder(msg, rec.holder, `application ${String(rec.application["applicationId"])}`);
    if (foreign) return foreign;
    const body = personalize(this.s.opts.templates.templates["application_read"]!.response!.body, { ids: {}, advanceVersion: false });
    (body["message"] as JsonObject)["application"] = clone(rec.application);
    (body["fdEnvelope"] as JsonObject)["correlation"] = { applicationId: rec.application["applicationId"] as string, quoteId: rec.application["quoteId"] as string, applicationVersion: rec.application["version"] as number };
    return { kind: "sync", body };
  }
}
