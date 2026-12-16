/**
 * The default fixture set: the data the engine's mock issuer, mock investor app and mock index
 * answer from. It is taken from the spec's worked examples (fd-protocol 28394cb,
 * `components.examples`), whose one worked journey is a 62-year-old resident individual on
 * `fd.exampledistributor.in` booking ₹5,00,000 for one year, cumulative, with ExampleBank.
 * `test/fixtures.test.ts` pins every object below that comes from an example to that example,
 * so the two cannot drift.
 *
 * What is **not** in the spec's examples, and is marked `fixture` where it appears:
 * - the GENERAL one-year cumulative bucket of ExampleBank's rate card (7.50 %), with its
 *   maturity amount computed offline by the normative computation (`Compounding`) — the same
 *   method reproduces the spec's ₹5,41,216.04 for the senior-citizen bucket;
 * - the rate card object itself (the spec has discovery results that name it, but no rate card
 *   example), the issuers' capability profiles, the funding account's full number, the KYC and
 *   account-verification consents, and the issuer's collection account.
 *
 * Phase 1 rule: amounts must **agree** across calls. The engine never computes interest: a
 * quote's projected maturity amount comes from a price point here, and the deposit carries the
 * quote's figures unchanged.
 */
import type { JsonObject } from "../json.js";

/** A reference figure for one rate bucket: the maturity amount of `principal` from `valueDate`. */
export interface PricePoint {
  schemeId: string;
  rateCardId: string;
  tenure: { duration: number; unit: "DAY" | "MONTH" | "YEAR" };
  payoutFrequency: string;
  customerCategory: string;
  principal: string;
  maturityAmount: string;
  /** Where the figure comes from: a worked example, or `fixture` (computed offline). */
  source: string;
}

/** An issuer as the index knows it. */
export interface IssuerFixture {
  subscriberId: string;
  name: string;
  licenceType: "SCB" | "SFB" | "NBFC_D";
  /** The capability profile `discovery_capability_read` returns (`Participant`). */
  participant: JsonObject;
}

export interface InvestorFixture {
  /** The holder, as `party_submit` sends it (`SubmitPartiesRequest`). */
  holder: JsonObject;
  fatcaCrsDeclaration: JsonObject;
  /** What the investor selects at journey step 1: the quote request's terms (`QuoteRequest`). */
  selection: { schemeId: string; customerCategory?: string; depositTerms: JsonObject };
  /** The account `account_link` sends: account number and IFSC. */
  fundingAccount: JsonObject;
  /** The account the payment is made from (`InstructPaymentRequest`). */
  paymentSource: JsonObject;
  paymentMode: string;
  /** The nomination `nominee_register` sends, with its capture evidence (`RegisterNomineesRequest`). */
  nomination: JsonObject;
  /** Consent templates, one per purpose, for `consent_grant` (`GrantConsentRequest`). */
  consents: JsonObject[];
  /** The investor's PAN, as `eligibility_check` sends it. */
  identifiers: JsonObject[];
  /** The version of the terms text the investor is shown at confirmation. */
  termsVersionPresented: string;
}

export interface IssuerDeskFixture {
  /** Quote validity. The spec's minimum is 30 minutes; the worked quote is valid for 45. */
  quoteValidity: string;
  bindingConditions: string[];
  /** `Quote.taxProjection` and the deposit's `TaxProfile` start from these. */
  tds: { applicableTdsRate: JsonObject; threshold: JsonObject };
  /** The issuer's designated collection account, on the payment instruction. */
  collectionAccount: JsonObject;
  /** How long a payment instruction may sit in PENDING (`pendingUntil`). */
  pendingWindow: string;
  realisationCutOff: string;
  /** The issuer's declared `fieldConstraints` (from the session's declaration): it refuses a value outside one. */
  fieldConstraints?: JsonObject[];
}

export interface FdFixtures {
  /** The issuer the workbench plays in the DEPOSIT_ISSUER role; its schemes are re-homed to the workbench's identity. */
  homeIssuer: string;
  issuers: IssuerFixture[];
  /** `Scheme` objects (`ReadSchemeResponse`, `ReadSchemeNbfcResponse`). */
  schemes: JsonObject[];
  /** `RateCard` objects. */
  rateCards: JsonObject[];
  pricePoints: PricePoint[];
  /** The index's view: `DiscoveryResult`s (`DiscoveryQueryResponse`). */
  discoveryResults: JsonObject[];
  indexAsOf: string;
  investor: InvestorFixture;
  issuerDesk: IssuerDeskFixture;
}

const INR = (amount: string) => ({ amount, currency: "INR", minorUnits: 2 });
const COMPOUNDING = { frequency: "QUARTERLY", dayCountConvention: "ACT_365", roundingRule: "HALF_UP_TO_PAISA" };

const EXBANK_PREMATURE = {
  allowed: true,
  noInterestBefore: { duration: 7, unit: "DAY" },
  rateSlabBasis: "ORIGINAL_PRINCIPAL",
  bands: [
    {
      label: "7 days to 180 days",
      holdingFrom: { duration: 7, unit: "DAY" },
      holdingTo: { duration: 181, unit: "DAY" },
      rateApplicable: "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY",
      penaltyBasis: "RATE_REDUCTION",
      penaltyValue: { value: "0.50", basis: "PER_ANNUM" },
    },
    {
      label: "181 days to 1 year",
      holdingFrom: { duration: 181, unit: "DAY" },
      holdingTo: { duration: 1, unit: "YEAR" },
      rateApplicable: "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY",
      penaltyBasis: "RATE_REDUCTION",
      penaltyValue: { value: "1.00", basis: "PER_ANNUM" },
    },
    {
      label: "1 year and above",
      holdingFrom: { duration: 1, unit: "YEAR" },
      rateApplicable: "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY",
      penaltyBasis: "RATE_REDUCTION",
      penaltyValue: { value: "0.75", basis: "PER_ANNUM" },
    },
  ],
};

const EXBANK_PARTIAL = {
  allowed: true,
  minimumWithdrawal: INR("10000.00"),
  maximumWithdrawal: { percentOfPrincipal: 50 },
  multiples: INR("1000.00"),
  minimumRemainingBalance: INR("10000.00"),
  maxWithdrawals: { perDeposit: 2, perFinancialYear: 1 },
  minimumHoldingPeriod: { duration: 7, unit: "DAY" },
  remainderTreatment: "CONTINUES_AT_CONTRACTED_RATE",
  payoutFrequenciesEligible: ["MONTHLY", "QUARTERLY", "CUMULATIVE"],
  charges: INR("0.00"),
  cutOffTime: "15:00",
};

const DICGC = { covered: true, scheme: "DICGC", coverageLimit: INR("500000.00") };

/** ExampleBank's scheme — `ReadSchemeResponse.message.scheme`. */
const EXBANK_SCHEME = {
  schemeId: "SCH-EXBANK-REGULAR-001",
  issuerSubscriberId: "fd.examplebank.in",
  name: "ExampleBank Regular Fixed Deposit",
  version: "3",
  productClass: "REGULAR",
  tenureOptions: [
    { duration: 1, unit: "YEAR" },
    { duration: 2, unit: "YEAR" },
    { duration: 3, unit: "YEAR" },
  ],
  amountBounds: { min: INR("10000.00"), max: INR("20000000.00"), multiples: INR("1000.00"), currency: "INR" },
  payoutFrequencies: ["MONTHLY", "QUARTERLY", "CUMULATIVE"],
  compounding: COMPOUNDING,
  maturityOptionsSupported: ["AUTO_RENEW_PRINCIPAL", "AUTO_RENEW_PRINCIPAL_AND_INTEREST", "CREDIT_TO_LINKED_ACCOUNT"],
  prematureWithdrawal: EXBANK_PREMATURE,
  partialWithdrawal: EXBANK_PARTIAL,
  depositInsurance: DICGC,
  capabilities: {
    entityClassesAccepted: ["INDIVIDUAL_RESIDENT"],
    kycMethodsAccepted: ["ISSUER_HOSTED", "CKYC_LOOKUP", "EXISTING_RELATIONSHIP"],
    paymentModesAccepted: ["UPI", "IMPS", "NET_BANKING"],
    servicingActionsSupported: [
      "MATURITY_INSTRUCTION_UPDATE",
      "NOMINEE_UPDATE",
      "PAYOUT_ACCOUNT_CHANGE",
      "PREMATURE_FULL_WITHDRAWAL",
      "PARTIAL_WITHDRAWAL",
      "DOCUMENT_REQUEST",
      "TAX_DECLARATION_SUBMIT",
    ],
    vkycSequencing: "AFTER_FUNDING",
    vkycWindow: "P2BD",
    etbCheckSupported: true,
    nomination: {
      maxNominees: 4,
      modesSupported: ["SIMULTANEOUS", "SUCCESSIVE"],
      appointeeForMinorNominee: "OPTIONAL",
      authenticationMethodsAccepted: ["ELECTRONIC_SIGNATURE", "AADHAAR_E_AUTHENTICATION", "INTERNET_BANKING_2FA", "MOBILE_BANKING_2FA"],
    },
    autoRenewalSupported: true,
    loanAgainstDepositSupported: false,
  },
  effectiveFrom: "2026-09-01T00:00:00.000+05:30",
};

/** ExampleFinance's NBFC-D scheme — `ReadSchemeNbfcResponse.message.scheme`. */
const EXFIN_SCHEME = {
  schemeId: "SCH-EXFIN-PUBLIC-002",
  issuerSubscriberId: "fd.examplefinance.in",
  name: "ExampleFinance Public Deposit",
  version: "1",
  productClass: "REGULAR",
  tenureOptions: [
    { duration: 12, unit: "MONTH" },
    { duration: 24, unit: "MONTH" },
    { duration: 36, unit: "MONTH" },
  ],
  amountBounds: { min: INR("10000.00"), multiples: INR("1000.00"), currency: "INR" },
  payoutFrequencies: ["QUARTERLY", "CUMULATIVE"],
  compounding: COMPOUNDING,
  maturityOptionsSupported: ["AUTO_RENEW_PRINCIPAL", "CREDIT_TO_LINKED_ACCOUNT"],
  lockInPeriod: { duration: 3, unit: "MONTH" },
  prematureWithdrawal: {
    allowed: true,
    rateSlabBasis: "ORIGINAL_PRINCIPAL",
    bands: [
      {
        label: "3 months to 6 months",
        holdingFrom: { duration: 3, unit: "MONTH" },
        holdingTo: { duration: 6, unit: "MONTH" },
        rateApplicable: "NO_INTEREST",
        penaltyBasis: "NONE",
      },
      {
        label: "6 months to 12 months",
        holdingFrom: { duration: 6, unit: "MONTH" },
        holdingTo: { duration: 12, unit: "MONTH" },
        rateApplicable: "LOWEST_CARD_RATE_LESS_PENALTY",
        penaltyBasis: "RATE_REDUCTION",
        penaltyValue: { value: "2.00", basis: "PER_ANNUM" },
      },
      {
        label: "12 months and above",
        holdingFrom: { duration: 12, unit: "MONTH" },
        rateApplicable: "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY",
        penaltyBasis: "RATE_REDUCTION",
        penaltyValue: { value: "2.00", basis: "PER_ANNUM" },
      },
    ],
    emergencyWithdrawal: {
      available: true,
      maxPercentOfPrincipal: 50,
      maxAmount: INR("500000.00"),
      fullPrincipalForCriticalIllness: true,
      fullPrincipalUpTo: INR("10000.00"),
    },
  },
  partialWithdrawal: { allowed: false },
  depositInsurance: { covered: false },
  capabilities: {
    entityClassesAccepted: ["INDIVIDUAL_RESIDENT"],
    kycMethodsAccepted: ["ISSUER_HOSTED", "CKYC_LOOKUP"],
    paymentModesAccepted: ["UPI", "NET_BANKING"],
    servicingActionsSupported: [
      "MATURITY_INSTRUCTION_UPDATE",
      "NOMINEE_UPDATE",
      "PAYOUT_ACCOUNT_CHANGE",
      "PREMATURE_FULL_WITHDRAWAL",
      "DOCUMENT_REQUEST",
      "TAX_DECLARATION_SUBMIT",
    ],
    vkycSequencing: "BEFORE_FUNDING",
    vkycWindow: "P2BD",
    etbCheckSupported: false,
    nomination: {
      maxNominees: 1,
      modesSupported: ["SIMULTANEOUS"],
      appointeeForMinorNominee: "OPTIONAL",
      authenticationMethodsAccepted: ["AADHAAR_E_AUTHENTICATION", "WET_SIGNATURE"],
    },
    autoRenewalSupported: true,
    loanAgainstDepositSupported: false,
  },
  effectiveFrom: "2026-09-01T00:00:00.000+05:30",
};

/** ExampleBank's senior-citizen one-year cumulative bucket — `DiscoveryQueryResponse.results[1].bucket`. */
const EXBANK_SENIOR_1Y = {
  tenureFrom: { duration: 1, unit: "YEAR" },
  tenureTo: { duration: 1, unit: "YEAR" },
  customerCategory: "SENIOR_CITIZEN",
  callable: true,
  payoutFrequency: "CUMULATIVE",
  interestRate: { value: "8.00", basis: "PER_ANNUM" },
  effectiveYield: { value: "8.24", basis: "PER_ANNUM" },
  compounding: COMPOUNDING,
};

/** fixture: the general-category bucket. 7.50 % quarterly gives an effective yield of 7.71 %. */
const EXBANK_GENERAL_1Y = {
  ...EXBANK_SENIOR_1Y,
  customerCategory: "GENERAL",
  interestRate: { value: "7.50", basis: "PER_ANNUM" },
  effectiveYield: { value: "7.71", basis: "PER_ANNUM" },
};

/** The SFB's bucket — `DiscoveryQueryResponse.results[0].bucket`. */
const EXSFB_SENIOR_1Y = {
  ...EXBANK_SENIOR_1Y,
  interestRate: { value: "8.60", basis: "PER_ANNUM" },
  effectiveYield: { value: "8.88", basis: "PER_ANNUM" },
};

/** fixture: ExampleBank's rate card, named by the worked quote and the discovery results. */
const EXBANK_RATE_CARD = {
  rateCardId: "RC-EXBANK-2026-W38",
  issuerSubscriberId: "fd.examplebank.in",
  schemeId: "SCH-EXBANK-REGULAR-001",
  effectiveFrom: "2026-09-16T00:00:00.000+05:30",
  publishedAt: "2026-09-15T18:00:00.000+05:30",
  buckets: [EXBANK_SENIOR_1Y, EXBANK_GENERAL_1Y],
};

/** `DiscoveryQueryResponse.message.results`, in the example's order. */
const DISCOVERY_RESULTS = [
  {
    issuerSubscriberId: "fd.examplesfb.in",
    issuerName: "Example Small Finance Bank",
    issuerLicenceType: "SFB",
    schemeId: "SCH-EXSFB-REGULAR-007",
    schemeName: "Example SFB Term Deposit",
    schemeVersion: "11",
    rateCardId: "RC-EXSFB-2026-W38",
    rateCardEffectiveFrom: "2026-09-16T00:00:00.000+05:30",
    indicative: true,
    depositInsurance: DICGC,
    bucket: EXSFB_SENIOR_1Y,
  },
  {
    issuerSubscriberId: "fd.examplebank.in",
    issuerName: "ExampleBank",
    issuerLicenceType: "SCB",
    schemeId: "SCH-EXBANK-REGULAR-001",
    schemeName: "ExampleBank Regular Fixed Deposit",
    schemeVersion: "3",
    rateCardId: "RC-EXBANK-2026-W38",
    rateCardEffectiveFrom: "2026-09-16T00:00:00.000+05:30",
    indicative: true,
    depositInsurance: DICGC,
    bucket: EXBANK_SENIOR_1Y,
  },
];

/** fixture: a capability profile (`Participant`) built from the scheme's own capabilities. */
function participant(subscriberId: string, legalName: string, licenceType: string, scheme: JsonObject): JsonObject {
  const caps = scheme.capabilities as JsonObject;
  return {
    subscriberId,
    role: "DEPOSIT_ISSUER",
    legalName,
    regulatoryLicence: { regulator: "RBI", licenceType },
    actionGroups: ["BOOKING", "SERVICING", "DOCUMENTS", "GRIEVANCE"],
    capabilities: {
      supportedProductClasses: ["REGULAR"],
      entityClassesAccepted: caps.entityClassesAccepted as JsonObject[],
      kycMethodsAccepted: caps.kycMethodsAccepted as JsonObject[],
      paymentModesAccepted: caps.paymentModesAccepted as JsonObject[],
      servicingActionsSupported: caps.servicingActionsSupported as JsonObject[],
      etbCheckSupported: caps.etbCheckSupported as boolean,
      slaCommitments: [
        { obligation: "quote.response", window: "PT3S" },
        { obligation: "deposit.creation.after.realisation", window: "P1BD" },
      ],
    },
    grievanceContact: { nodalOfficerName: "Nodal Officer", email: `grievance@${subscriberId}` },
    declarationVersion: "1",
    declarationEffectiveFrom: "2026-09-01T00:00:00.000+05:30",
  };
}

/** The holder — `SubmitPartiesRequest.message.parties[0]`. */
const HOLDER = {
  partyId: "PTY-1",
  role: "HOLDER",
  entityClass: "INDIVIDUAL_RESIDENT",
  residencyStatus: "RESIDENT",
  name: "Kamala Iyer",
  dateOfBirth: "1964-03-11",
  holdingPattern: "SOLE",
  operatorAuthority: "SELF",
  identifiers: [{ type: "PAN", value: "ABCPI1234K" }],
  contact: { mobile: "+91-9876543210", email: "kamala.iyer@example.in", preferredLanguage: "en-IN" },
  address: [
    {
      purpose: "RESIDENTIAL",
      line1: "14 Nungambakkam High Road",
      city: "Chennai",
      state: "Tamil Nadu",
      pincode: "600034",
      country: "IN",
    },
  ],
  taxResidency: [{ country: "IN", taxIdentificationNumber: "ABCPI1234K", isPrimary: true }],
  verificationBasis: [
    {
      attribute: "dateOfBirth",
      method: "AADHAAR_EKYC",
      verifiedAt: "2026-09-17T10:20:55.000+05:30",
      verifiedBy: "fd.examplebank.in",
      evidenceRef: "EKYC-77120031-A",
    },
    {
      attribute: "mobile",
      method: "OTP_VERIFIED",
      verifiedAt: "2026-09-17T10:20:12.000+05:30",
      verifiedBy: "fd.exampledistributor.in",
    },
  ],
};

/** `SubmitPartiesRequest.message.fatcaCrsDeclaration`. */
const FATCA = {
  declarationVersion: "fatca-crs-v3",
  declaredAt: "2026-09-17T10:21:35.000+05:30",
  isUsPerson: false,
  countryOfBirth: "IN",
  taxResidency: [{ country: "IN", taxIdentificationNumber: "ABCPI1234K", isPrimary: true }],
};

/** `RegisterNomineesRequest.message`: two adult nominees, 60/40. */
const NOMINATION = {
  mode: "SIMULTANEOUS",
  nominees: [
    {
      partyId: "PTY-2",
      role: "NOMINEE",
      entityClass: "INDIVIDUAL_RESIDENT",
      residencyStatus: "RESIDENT",
      name: "Ravi Iyer",
      dateOfBirth: "1990-11-02",
      relationshipToHolder: "SON",
      nomineeAllocationPercent: 60,
    },
    {
      partyId: "PTY-3",
      role: "NOMINEE",
      entityClass: "INDIVIDUAL_RESIDENT",
      residencyStatus: "RESIDENT",
      name: "Meera Iyer",
      dateOfBirth: "1993-04-19",
      relationshipToHolder: "DAUGHTER",
      nomineeAllocationPercent: 40,
    },
  ],
  capture: {
    capturedAt: "2026-09-17T10:24:01.000+05:30",
    capturedBy: "fd.exampledistributor.in",
    declarationTextVersion: "nomination-text-v1.0-en-IN",
    authenticationMethod: "AADHAAR_E_AUTHENTICATION",
    authenticationRef: "AUTH-EXAPP-2026-0917-55102",
  },
};

/** Consent templates. ELIGIBILITY_CHECK and DEPOSIT_BOOKING are `GrantConsentRequest`'s; KYC and ACCOUNT_VERIFICATION are fixture. */
const CONSENT_COMMON = {
  grantedBy: "PTY-1",
  state: "GRANTED",
  capturedMode: "IN_APP_CHECKBOX",
  declarationTextVersion: "consent-text-v2.1-en-IN",
};
const CONSENTS = [
  {
    ...CONSENT_COMMON,
    purpose: "ELIGIBILITY_CHECK",
    dataCategories: ["IDENTITY"],
    validity: "PT1H",
    retentionPolicy: { retentionPeriod: "P30D" },
    withdrawalConsequences: [
      { dataCategory: "IDENTITY", consequence: "PROCESSING_STOPS", explanation: "The existing-customer check will not be performed or repeated." },
    ],
  },
  {
    ...CONSENT_COMMON,
    purpose: "KYC",
    dataCategories: ["IDENTITY", "ADDRESS", "KYC_DOCUMENTS"],
    validity: "P2D",
  },
  {
    ...CONSENT_COMMON,
    purpose: "ACCOUNT_VERIFICATION",
    dataCategories: ["FINANCIAL_ACCOUNT"],
    validity: "P2D",
  },
  {
    ...CONSENT_COMMON,
    purpose: "DEPOSIT_BOOKING",
    dataCategories: ["IDENTITY", "CONTACT", "ADDRESS", "FINANCIAL_ACCOUNT", "TAX"],
    validity: "P1Y",
    withdrawalConsequences: [
      {
        dataCategory: "FINANCIAL_ACCOUNT",
        consequence: "CANNOT_BE_UNWOUND",
        explanation:
          "Once the deposit is booked it is a contract with the bank; withdrawing consent does not close it. Use premature withdrawal instead.",
      },
    ],
  },
];

const DEFAULT_FIXTURES: FdFixtures = {
  homeIssuer: "fd.examplebank.in",
  issuers: [
    { subscriberId: "fd.examplebank.in", name: "ExampleBank", licenceType: "SCB", participant: participant("fd.examplebank.in", "ExampleBank Limited", "SCB", EXBANK_SCHEME) },
    { subscriberId: "fd.examplefinance.in", name: "ExampleFinance", licenceType: "NBFC_D", participant: participant("fd.examplefinance.in", "ExampleFinance Limited", "NBFC_D", EXFIN_SCHEME) },
    {
      subscriberId: "fd.examplesfb.in",
      name: "Example Small Finance Bank",
      licenceType: "SFB",
      participant: {
        subscriberId: "fd.examplesfb.in",
        role: "DEPOSIT_ISSUER",
        legalName: "Example Small Finance Bank Limited",
        regulatoryLicence: { regulator: "RBI", licenceType: "SFB" },
        actionGroups: ["BOOKING", "SERVICING"],
        declarationVersion: "1",
        declarationEffectiveFrom: "2026-09-01T00:00:00.000+05:30",
      },
    },
  ],
  schemes: [EXBANK_SCHEME, EXFIN_SCHEME],
  rateCards: [EXBANK_RATE_CARD],
  pricePoints: [
    {
      schemeId: "SCH-EXBANK-REGULAR-001",
      rateCardId: "RC-EXBANK-2026-W38",
      tenure: { duration: 1, unit: "YEAR" },
      payoutFrequency: "CUMULATIVE",
      customerCategory: "SENIOR_CITIZEN",
      principal: "500000.00",
      maturityAmount: "541216.04",
      source: "QuoteResponse (Compounding worked example)",
    },
    {
      schemeId: "SCH-EXBANK-REGULAR-001",
      rateCardId: "RC-EXBANK-2026-W38",
      tenure: { duration: 1, unit: "YEAR" },
      payoutFrequency: "CUMULATIVE",
      customerCategory: "GENERAL",
      principal: "500000.00",
      maturityAmount: "538567.90",
      source: "fixture: 7.50 % by the normative computation (Compounding)",
    },
  ],
  discoveryResults: DISCOVERY_RESULTS,
  indexAsOf: "2026-09-17T10:05:00.000+05:30",
  investor: {
    holder: HOLDER,
    fatcaCrsDeclaration: FATCA,
    selection: {
      schemeId: "SCH-EXBANK-REGULAR-001",
      customerCategory: "SENIOR_CITIZEN",
      depositTerms: {
        principal: INR("500000.00"),
        tenure: { duration: 1, unit: "YEAR" },
        payoutFrequency: "CUMULATIVE",
        maturityInstruction: { instruction: "CREDIT_TO_LINKED_ACCOUNT" },
      },
    },
    fundingAccount: {
      accountDataType: "ACCOUNT",
      accountNumber: "50100012344417",
      ifsc: "EXMP0000123",
      accountHolderName: "Kamala Iyer",
      accountType: "SAVINGS",
      bankName: "ExampleBank",
    },
    paymentSource: { accountDataType: "VPA", vpa: "kamala@examplepsp", accountHolderName: "Kamala Iyer", accountType: "SAVINGS" },
    paymentMode: "UPI",
    nomination: NOMINATION,
    consents: CONSENTS,
    identifiers: [{ type: "PAN", value: "ABCPI1234K" }],
    termsVersionPresented: "fd-terms-v4.2-en-IN",
  },
  issuerDesk: {
    quoteValidity: "PT45M",
    bindingConditions: ["FUNDS_REALISED_WITHIN_VALIDITY", "CUSTOMER_CATEGORY_ELIGIBILITY_CONFIRMED", "ENTITY_CLASS_ACCEPTED"],
    tds: { applicableTdsRate: { value: "10.00", basis: "PER_ANNUM" }, threshold: INR("100000.00") },
    collectionAccount: {
      accountDataType: "ACCOUNT",
      accountNumber: "00012345678901",
      ifsc: "EXMP0000001",
      accountHolderName: "ExampleBank Fixed Deposit Collections",
      accountType: "CURRENT",
      bankName: "ExampleBank",
    },
    pendingWindow: "P2D",
    realisationCutOff: "UPI: realised by 15:00 IST takes value the next business day",
  },
};

/** A fresh, deep copy of the default fixture set. */
export function defaultFixtures(): FdFixtures {
  return structuredClone(DEFAULT_FIXTURES);
}
