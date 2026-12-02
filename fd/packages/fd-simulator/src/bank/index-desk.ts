/** The index: this issuer's own scheme, rate card and capability profile, and discovery over them (P-11). */
import type { InboundMessage, InboundOutcome, JsonObject } from "@ondc-fd/fd-edge";
import { addTenure, daysBetween, effectiveYield } from "@ondc-fd/fd-engine";
import { istTimestamp } from "@ondc-fd/fd-wire";
import { ISSUER_LICENCE, ISSUER_NAME, amountOf, clone, isObj, rateOf, tenureOf } from "./support.ts";
import type { Bucket } from "./support.ts";
import type { BankState } from "./state.ts";
import type { BankModules } from "./modules.ts";

export class IndexDesk {
  readonly s: BankState;
  readonly m: BankModules;
  constructor(s: BankState, m: BankModules) {
    this.s = s;
    this.m = m;
  }

  /** The index's answers: this issuer's own scheme, rate card and capability profile, and a discovery over them. */
  index(msg: InboundMessage): InboundOutcome {
    const corr = {};
    switch (msg.route.action) {
      case "discovery_scheme_read":
        return msg.params["schemeId"] === this.s.scheme["schemeId"] ? this.s.answer("discovery_scheme_read", { scheme: clone(this.s.scheme) }, corr) : this.s.unknown("scheme", msg.params["schemeId"] ?? "");
      case "discovery_ratecard_read":
        return msg.params["rateCardId"] === this.s.rateCard["rateCardId"] ? this.s.answer("discovery_ratecard_read", { rateCard: clone(this.s.rateCard) }, corr) : this.s.unknown("rate card", msg.params["rateCardId"] ?? "");
      case "discovery_capability_read":
        return msg.params["subscriberId"] === this.s.opts.identity.subscriberId ? this.s.answer("discovery_capability_read", { participant: this.participant() }, corr) : this.s.unknown("capability profile for", msg.params["subscriberId"] ?? "");
      default:
        return this.s.answer("discovery_schemes_query", this.discovery((msg.body?.["message"] as JsonObject | undefined) ?? {}), corr);
    }
  }

  /** This issuer as the index publishes it: its declared groups and the scheme's capabilities. */
  participant(): JsonObject {
    const caps = this.s.scheme["capabilities"] as JsonObject;
    return {
      subscriberId: this.s.opts.identity.subscriberId,
      role: "DEPOSIT_ISSUER",
      legalName: ISSUER_NAME,
      regulatoryLicence: { regulator: "RBI", licenceType: ISSUER_LICENCE },
      actionGroups: ["BOOKING", "SERVICING", "DOCUMENTS", "GRIEVANCE"],
      capabilities: {
        supportedProductClasses: [this.s.scheme["productClass"] as string],
        entityClassesAccepted: clone(caps["entityClassesAccepted"]),
        kycMethodsAccepted: clone(caps["kycMethodsAccepted"]),
        paymentModesAccepted: clone(caps["paymentModesAccepted"]),
        servicingActionsSupported: clone(caps["servicingActionsSupported"]),
        etbCheckSupported: caps["etbCheckSupported"] as boolean,
      },
      declarationVersion: "1",
      declarationEffectiveFrom: String(this.s.scheme["effectiveFrom"]),
    };
  }

  /** discovery_schemes_query over this issuer's rate card: every bucket the filters admit, sorted and paged. */
  discovery(m: JsonObject): JsonObject {
    const f = isObj(m["filters"]) ? (m["filters"] as JsonObject) : {};
    const ref = this.s.today();
    const days = (t: unknown) => daysBetween(ref, addTenure(ref, tenureOf(t).duration, tenureOf(t).unit));
    const insurance = this.s.scheme["depositInsurance"] as JsonObject;
    const partialAllowed = isObj(this.s.scheme["partialWithdrawal"]) && (this.s.scheme["partialWithdrawal"] as JsonObject)["allowed"] === true;
    const ok = (b: Bucket) => {
      const lo = days(b.tenureFrom);
      const hi = days(b.tenureTo);
      if (f["tenureFrom"] !== undefined && hi < days(f["tenureFrom"])) return false;
      if (f["tenureTo"] !== undefined && lo > days(f["tenureTo"])) return false;
      if (f["amount"] !== undefined) {
        const a = amountOf(f["amount"]);
        if (a.cmp(amountOf(b.amountSlabFrom)) < 0 || a.cmp(amountOf(b.amountSlabTo)) > 0) return false;
      }
      if (f["minimumInterestRate"] !== undefined && rateOf(b.interestRate).cmp(rateOf(f["minimumInterestRate"])) < 0) return false;
      if (f["customerCategory"] !== undefined && b.customerCategory !== f["customerCategory"]) return false;
      if (f["payoutFrequency"] !== undefined && b.payoutFrequency !== f["payoutFrequency"]) return false;
      if (f["productClass"] !== undefined && this.s.scheme["productClass"] !== f["productClass"]) return false;
      if (Array.isArray(f["issuerSubscriberIds"]) && !(f["issuerSubscriberIds"] as string[]).includes(this.s.opts.identity.subscriberId)) return false;
      if (Array.isArray(f["issuerLicenceTypes"]) && !(f["issuerLicenceTypes"] as string[]).includes(ISSUER_LICENCE)) return false;
      if (f["insuredOnly"] === true && insurance["covered"] !== true) return false;
      if ((f["callableOnly"] ?? true) === true && (b as unknown as JsonObject)["callable"] !== true) return false;
      if (typeof f["partialWithdrawalAllowed"] === "boolean" && f["partialWithdrawalAllowed"] !== partialAllowed) return false;
      return true;
    };
    const results = (this.s.rateCard["buckets"] as unknown as Bucket[]).filter(ok).map((b) => ({
      issuerSubscriberId: this.s.opts.identity.subscriberId,
      issuerName: ISSUER_NAME,
      issuerLicenceType: ISSUER_LICENCE,
      schemeId: this.s.scheme["schemeId"] as string,
      schemeName: this.s.scheme["name"] as string,
      schemeVersion: String(this.s.scheme["version"]),
      bucket: clone<JsonObject>(b),
      rateCardId: this.s.rateCard["rateCardId"] as string,
      rateCardEffectiveFrom: this.s.rateCard["effectiveFrom"] as string,
      depositInsurance: clone<JsonObject>(insurance),
      partialWithdrawalAllowed: partialAllowed,
      indicative: true,
    }));
    const sort = String(m["sort"] ?? "EFFECTIVE_YIELD_DESC");
    const yieldOf = (r: { bucket: JsonObject }) => rateOf(r.bucket["effectiveYield"]);
    const rate = (r: { bucket: JsonObject }) => rateOf(r.bucket["interestRate"]);
    results.sort((a, b) =>
      sort === "INTEREST_RATE_DESC" ? rate(b).cmp(rate(a)) : sort === "TENURE_ASC" ? days(a.bucket["tenureFrom"]) - days(b.bucket["tenureFrom"]) : sort === "ISSUER_NAME_ASC" ? 0 : yieldOf(b).cmp(yieldOf(a)),
    );
    const page = isObj(m["page"]) ? (m["page"] as JsonObject) : {};
    const size = Number(page["pageSize"] ?? 25);
    const number = Number(page["pageNumber"] ?? 1);
    return { results: results.slice((number - 1) * size, number * size), totalCount: results.length, indexAsOf: istTimestamp(this.s.now()) };
  }
}
