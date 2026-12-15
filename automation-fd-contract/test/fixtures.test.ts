import { describe, expect, it } from "vitest";
import { defaultFixtures, type JsonObject } from "../src/index.js";
import { example } from "./helpers.js";
import { componentErrors } from "./schema.js";

const fx = defaultFixtures();
const scheme = (id: string) => fx.schemes.find((s) => s.schemeId === id) as JsonObject;

describe("default fixtures, pinned to the spec's worked examples", () => {
  it("ExampleBank's scheme is ReadSchemeResponse's", () => {
    expect(scheme("SCH-EXBANK-REGULAR-001")).toEqual(example("ReadSchemeResponse").message.scheme);
  });

  it("ExampleFinance's NBFC-D scheme is ReadSchemeNbfcResponse's", () => {
    expect(scheme("SCH-EXFIN-PUBLIC-002")).toEqual(example("ReadSchemeNbfcResponse").message.scheme);
  });

  it("the index's results are DiscoveryQueryResponse's", () => {
    expect(fx.discoveryResults).toEqual(example("DiscoveryQueryResponse").message.results);
    expect(fx.indexAsOf).toBe(example("DiscoveryQueryResponse").message.indexAsOf);
  });

  it("the senior-citizen bucket is the one the discovery result and the worked quote price", () => {
    const card = fx.rateCards.find((r) => r.rateCardId === "RC-EXBANK-2026-W38") as JsonObject;
    const quote = example("QuoteResponse").message.quote;
    const bucket = (card.buckets as JsonObject[]).find((b) => b.customerCategory === "SENIOR_CITIZEN");
    expect(bucket).toEqual(example("DiscoveryQueryResponse").message.results[1].bucket);
    expect(bucket?.interestRate).toEqual(quote.interestRate);
    expect(bucket?.effectiveYield).toEqual(quote.effectiveYield);
  });

  it("the worked quote's price point is the quote's own figure", () => {
    const quote = example("QuoteResponse").message.quote;
    const point = fx.pricePoints.find((p) => p.customerCategory === "SENIOR_CITIZEN");
    expect(point).toMatchObject({ principal: quote.requestedAmount.amount, maturityAmount: quote.projectedMaturityAmount.amount, rateCardId: quote.rateCardId });
  });

  it("the quote's withdrawal terms are the scheme's", () => {
    const quote = example("QuoteResponse").message.quote;
    expect(scheme("SCH-EXBANK-REGULAR-001").prematureWithdrawal).toEqual(quote.prematureWithdrawalTerms);
    expect(scheme("SCH-EXBANK-REGULAR-001").partialWithdrawal).toEqual(quote.partialWithdrawalTerms);
  });

  it("the investor is the worked journey's: SubmitPartiesRequest, RegisterNomineesRequest, QuoteRequest, InstructPaymentRequest", () => {
    const parties = example("SubmitPartiesRequest").message;
    expect(fx.investor.holder).toEqual(parties.parties[0]);
    expect(fx.investor.fatcaCrsDeclaration).toEqual(parties.fatcaCrsDeclaration);
    expect(fx.investor.nomination).toEqual(example("RegisterNomineesRequest").message);
    const q = example("QuoteRequest").message;
    expect(fx.investor.selection).toEqual({ schemeId: q.schemeId, customerCategory: q.customerCategory, depositTerms: q.depositTerms });
    expect(fx.investor.paymentSource).toEqual(example("InstructPaymentRequest").message.paymentInstruction.sourceAccount);
  });

  it("the ELIGIBILITY_CHECK and DEPOSIT_BOOKING consent templates are GrantConsentRequest's", () => {
    const granted = example("GrantConsentRequest").message.consents as JsonObject[];
    for (const template of fx.investor.consents.filter((c) => ["ELIGIBILITY_CHECK", "DEPOSIT_BOOKING"].includes(String(c.purpose)))) {
      const original = granted.find((c) => c.purpose === template.purpose) as JsonObject;
      for (const key of ["grantedBy", "purpose", "dataCategories", "state", "capturedMode", "declarationTextVersion", "withdrawalConsequences"]) {
        if (template[key] !== undefined) expect(template[key], `${String(template.purpose)}.${key}`).toEqual(original[key]);
      }
    }
  });

  it("is a fresh copy each time", () => {
    const a = defaultFixtures();
    (a.schemes[0] as JsonObject).name = "changed";
    expect(defaultFixtures().schemes[0]?.name).toBe("ExampleBank Regular Fixed Deposit");
  });
});

describe("default fixtures, valid against the spec's schemas", () => {
  it.each(fx.schemes.map((s) => [s.schemeId, s] as const))("Scheme %s", (_, s) => expect(componentErrors("Scheme", s)).toEqual([]));
  it.each(fx.rateCards.map((r) => [r.rateCardId, r] as const))("RateCard %s", (_, r) => expect(componentErrors("RateCard", r)).toEqual([]));
  it.each(fx.discoveryResults.map((r) => [r.schemeId, r] as const))("DiscoveryResult %s", (_, r) => expect(componentErrors("DiscoveryResult", r)).toEqual([]));
  it.each(fx.issuers.map((i) => [i.subscriberId, i.participant] as const))("Participant %s", (_, p) => expect(componentErrors("Participant", p)).toEqual([]));
  it("Party (holder), Nomination, Account (funding, payment, collection), FatcaCrsDeclaration", () => {
    expect(componentErrors("Party", fx.investor.holder)).toEqual([]);
    expect(componentErrors("Nomination", fx.investor.nomination)).toEqual([]);
    expect(componentErrors("Account", fx.investor.fundingAccount)).toEqual([]);
    expect(componentErrors("Account", fx.investor.paymentSource)).toEqual([]);
    expect(componentErrors("Account", fx.issuerDesk.collectionAccount)).toEqual([]);
    expect(componentErrors("FatcaCrsDeclaration", fx.investor.fatcaCrsDeclaration)).toEqual([]);
  });
  it("binding conditions are the closed list", () => {
    expect(componentErrors("Quote", { bindingConditions: fx.issuerDesk.bindingConditions }).filter((e) => e.includes("bindingConditions"))).toEqual([]);
  });
});
