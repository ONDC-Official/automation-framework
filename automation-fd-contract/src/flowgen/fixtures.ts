/**
 * The engine's fixtures for one session, built from the declaration (phase 3). Every scheme the
 * rules saw becomes a scheme the engine knows, with a rate card, price points and a discovery
 * result, so either engine can price and book it:
 * - an issuer under test: its declared schemes, the declared fields over the home scheme's, so
 *   the mock investor quotes and books each scheme with terms that scheme accepts;
 * - an investor app under test: the mock schemes M-1, M-2, M-R under ids of their own
 *   (`SCH-WBMOCK-M1`, …), so the mock issuer offers, prices and enforces each one.
 *
 * `selections` holds, per scheme, the terms the investor side uses for it; `withSchemeInputs`
 * puts them on a flow's own steps, so each flow books its own scheme.
 */
import { defaultFixtures, type FdFixtures, type PricePoint } from "../fixtures/index.js";
import { isRecord, type JsonObject } from "../json.js";
import type { GeneratedFlow, GeneratedMessageStep } from "./build.js";
import type { FdDeclaration } from "./declaration.js";
import type { SchemeFacts } from "./types.js";
import { effectiveYield, type CompoundingBasis } from "../engine/interest.js";

/** The investor-side terms for one scheme. */
export interface SchemeSelection {
  schemeId: string;
  customerCategory: string;
  depositTerms: JsonObject;
  paymentMode: string;
  kycMethod: string;
  nomination: JsonObject;
}

export interface SessionFixtures {
  fixtures: FdFixtures;
  /** The rules' scheme id → the scheme id in the fixtures (the same for a declared scheme). */
  schemeIds: Record<string, string>;
  /** Fixture scheme id → the terms the investor side books it with. */
  selections: Record<string, SchemeSelection>;
  /** One line per scheme: the terms chosen for it. */
  log: string[];
}

/** The ids the mock schemes carry in the fixtures and on the wire. */
export const MOCK_SCHEME_IDS: Readonly<Record<string, string>> = { "M-1": "SCH-WBMOCK-M1", "M-2": "SCH-WBMOCK-M2", "M-R": "SCH-WBMOCK-MR" };

// The tenure booked when a scheme offers it, and the one offered when a scheme lists none.
const ONE_YEAR = { duration: 1, unit: "YEAR" };
const rec = (v: unknown): JsonObject => (isRecord(v) ? (v as JsonObject) : {});
const clone = <T>(v: T): T => structuredClone(v);
// Structural equality for small JSON values built in the same key order (tenures, etc.).
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** Nomination capture authentication methods the engine can draft. */
export const NOMINATION_AUTH_METHODS = ["ELECTRONIC_SIGNATURE", "AADHAAR_E_AUTHENTICATION", "INTERNET_BANKING_2FA", "MOBILE_BANKING_2FA", "WET_SIGNATURE"] as const;
// `prefer` if the scheme allows it, else the scheme's first allowed value (undefined if none).
const pick = <T>(prefer: T, from: readonly T[]): T | undefined => (from.includes(prefer) ? prefer : from[0]);

/** A decimal rupee string as integer paise, so bounds and multiples compare exactly; null if malformed. */
function toPaise(amount: unknown): bigint | null {
  if (typeof amount !== "string" || !/^\d+(\.\d{1,2})?$/.test(amount)) return null;
  const [r, f = ""] = amount.split(".");
  return BigInt(r as string) * 100n + BigInt((f + "00").slice(0, 2));
}
const fromPaise = (p: bigint): string => `${p / 100n}.${(p % 100n).toString().padStart(2, "0")}`;

/** A principal the scheme's amount bounds accept: the preferred one if it fits, else the minimum. */
function principalFor(bounds: JsonObject, preferred: JsonObject): JsonObject {
  const want = toPaise(preferred.amount);
  const min = toPaise(rec(bounds.min).amount);
  const max = toPaise(rec(bounds.max).amount);
  const mult = toPaise(rec(bounds.multiples).amount);
  if (want === null) return preferred;
  const fits = (p: bigint): boolean => (min === null || p >= min) && (max === null || p <= max) && (mult === null || mult === 0n || p % mult === 0n);
  if (fits(want)) return preferred;
  if (min !== null && fits(min)) return { ...preferred, amount: fromPaise(min) };
  return preferred;
}

const SINGLE_BAND = ["rateApplicable", "penaltyBasis", "penaltyValue"] as const;

/**
 * The home scheme's premature-withdrawal terms with the flow's laid over them, in one form only:
 * PrematureWithdrawalTerms is either `bands` or the single band (rateApplicable, penaltyBasis,
 * penaltyValue), never both. The form the flow's own terms use wins.
 */
function withdrawalTerms(home: JsonObject, over: JsonObject): JsonObject {
  const t: JsonObject = { ...clone(home), ...clone(over) };
  if (SINGLE_BAND.some((k) => k in over)) delete t.bands;
  else if ("bands" in over || "bands" in t) for (const k of SINGLE_BAND) delete t[k];
  return t;
}

/** The nomination for a scheme: the fixture's nominees cut to the scheme's limit, in a mode it accepts. */
function nominationFor(base: JsonObject, f: SchemeFacts, authMethods: unknown): JsonObject {
  const n = clone(base);
  const nominees = Array.isArray(n.nominees) ? (n.nominees as JsonObject[]) : [];
  const count = Math.max(1, Math.min(nominees.length, f.nomination.maxNominees));
  const kept = nominees.slice(0, count);
  // Allocations must total 100; with one nominee left, it takes everything.
  if (count === 1 && kept[0]) kept[0].nomineeAllocationPercent = 100;
  n.nominees = kept;
  const mode = pick(String(n.mode), f.nomination.modes);
  if (mode) n.mode = mode;
  // Capture with an authentication method the scheme accepts, among those the engine can draft.
  const auth = Array.isArray(authMethods) ? authMethods.filter((a): a is string => typeof a === "string" && (NOMINATION_AUTH_METHODS as readonly string[]).includes(a)) : [];
  const capture = rec(n.capture);
  const method = pick(String(capture.authenticationMethod), auth);
  if (method) n.capture = { ...capture, authenticationMethod: method };
  return n;
}

export interface FixturesInput {
  declaration: FdDeclaration;
  /** The schemes as the rules saw them (`GenerateResult.schemes`). */
  schemes: SchemeFacts[];
  /** The fixtures to build on; the engine's defaults when absent. */
  base?: FdFixtures;
}

/**
 * The session's fixtures: the base fixtures plus one priced scheme per scheme the rules saw, each
 * modelled on the home issuer's scheme, and the investor-side terms to book each with.
 */
export function fixturesFor(input: FixturesInput): SessionFixtures {
  const base = input.base ? clone(input.base) : defaultFixtures();
  const log: string[] = [];
  const home = base.schemes.find((s) => s.issuerSubscriberId === base.homeIssuer) ?? (base.schemes[0] as JsonObject);
  const homeCard = base.rateCards.find((c) => c.schemeId === home.schemeId) ?? (base.rateCards[0] as JsonObject);
  const homePoints = base.pricePoints.filter((p) => p.schemeId === home.schemeId && p.rateCardId === homeCard.rateCardId);
  const homeResult = base.discoveryResults.find((r) => r.schemeId === home.schemeId) ?? (base.discoveryResults[0] as JsonObject);
  // Declared field limits replace the fixtures' issuer-desk limits.
  const fcs = (input.declaration.participant as { capabilities?: { fieldConstraints?: unknown } } | undefined)?.capabilities?.fieldConstraints;
  if (Array.isArray(fcs) && fcs.length) base.issuerDesk.fieldConstraints = clone(fcs.filter(isRecord) as JsonObject[]);
  const declared = new Map((input.declaration.schemes ?? []).filter(isRecord).map((s) => [String(s.schemeId), s as JsonObject]));
  const sel = base.investor.selection;

  const schemeIds: Record<string, string> = {};
  const selections: Record<string, SchemeSelection> = {};
  const known = new Set(base.schemes.map((s) => String(s.schemeId)));

  for (const f of input.schemes) {
    // Mock schemes get wire-safe ids; a declared scheme keeps its own.
    const id = f.gen ? (MOCK_SCHEME_IDS[f.id] ?? `SCH-WBMOCK-${f.id.replace(/\W/g, "")}`) : f.id;
    schemeIds[f.id] = id;
    if (selections[id]) continue; // an EITHER scheme is two facts, one fixture scheme
    const d = declared.get(f.id) ?? {};
    const dCaps = rec(d.capabilities);
    // Home capabilities, then the declared ones, then the facts the rules used, so the engine
    // enforces exactly what the flows assume.
    const caps: JsonObject = {
      ...clone(rec(home.capabilities)),
      ...clone(dCaps),
      entityClassesAccepted: [...f.ec],
      kycMethodsAccepted: [...f.kyc],
      paymentModesAccepted: [...f.pay],
      servicingActionsSupported: [...f.svc],
      // A declared scheme keeps its declared timing (EITHER too, which the facts split in two);
      // a mock scheme takes its one timing.
      vkycSequencing: f.gen ? (f.vk[0] ?? "NOT_REQUIRED") : (typeof dCaps.vkycSequencing === "string" ? dCaps.vkycSequencing : (f.vk[0] ?? "NOT_REQUIRED")),
      etbCheckSupported: f.etb,
      autoRenewalSupported: f.renew,
      nomination: { ...rec(rec(home.capabilities).nomination), ...rec(dCaps.nomination), maxNominees: f.nomination.maxNominees, modesSupported: [...f.nomination.modes] },
    };
    // A window only when the facts carry one; the home scheme's must not leak in.
    if (f.vkw) caps.vkycWindow = f.vkw;
    else delete caps.vkycWindow;
    if (f.waiver) caps.kycWaiverRule = clone(f.waiver as JsonObject);
    const scheme: JsonObject = {
      ...clone(home),
      ...clone(d),
      schemeId: id,
      issuerSubscriberId: home.issuerSubscriberId ?? base.homeIssuer,
      name: f.gen ? `Workbench mock scheme ${f.id}` : (typeof d.name === "string" ? d.name : `Scheme ${id}`),
      payoutFrequencies: [...f.pf],
      maturityOptionsSupported: [...f.mo],
      prematureWithdrawal: withdrawalTerms(rec(home.prematureWithdrawal), f.pw as JsonObject),
      partialWithdrawal: f.partial ? clone(rec(home.partialWithdrawal)) : { allowed: false },
      capabilities: caps,
    };
    // Tenures as the scheme lists them (one year if none); book one year where offered.
    const tenures = Array.isArray(scheme.tenureOptions) && scheme.tenureOptions.length ? (scheme.tenureOptions as JsonObject[]) : [ONE_YEAR];
    scheme.tenureOptions = clone(tenures);
    const tenure = tenures.find((t) => same(t, ONE_YEAR)) ?? (tenures[0] as JsonObject);
    const pf = pick("CUMULATIVE", f.pf) ?? "CUMULATIVE";

    // The rate card and price points: the home scheme's, moved to this scheme's tenure and payout.
    // A scheme the base already has keeps its rate card id; a new one gets `RC-<scheme id>`.
    const rateCardId = known.has(id) ? String(homeCard.rateCardId) : `RC-${id.replace(/^SCH-/, "")}`;
    // One bucket and price point per declared payout frequency (the quoted one first); each yield
    // is the normative one for the scheme's compounding (a non-cumulative yield is the rate).
    const pfs = [pf, ...f.pf.filter((v) => v !== pf)];
    const basis = rec(scheme.compounding) as unknown as CompoundingBasis;
    const yieldOf = (rate: unknown, p: string): JsonObject => ({ value: effectiveYield(String(rec(rate).value), basis, p), basis: "PER_ANNUM" });
    const buckets = pfs.flatMap((p) =>
      (Array.isArray(homeCard.buckets) ? (homeCard.buckets as JsonObject[]) : []).map((b): JsonObject => ({ ...clone(b), tenureFrom: clone(tenure), tenureTo: clone(tenure), payoutFrequency: p, effectiveYield: yieldOf(b.interestRate, p) })),
    );
    const points: PricePoint[] = pfs.flatMap((p) =>
      homePoints.map((hp) => ({ ...clone(hp), schemeId: id, rateCardId, tenure: clone(tenure) as PricePoint["tenure"], payoutFrequency: p, ...(p === "CUMULATIVE" ? {} : { maturityAmount: hp.principal }), source: `${hp.source}; carried to ${id}` })),
    );
    if (known.has(id)) {
      // A declared scheme the base already prices (the harness's): keep the base's own data, add what is missing.
      const i = base.schemes.findIndex((s) => s.schemeId === id);
      base.schemes[i] = { ...scheme, tenureOptions: base.schemes[i]?.tenureOptions ?? tenures };
      for (const p of points) if (!base.pricePoints.some((q) => q.schemeId === id && same(q.tenure, p.tenure) && q.payoutFrequency === p.payoutFrequency && q.customerCategory === p.customerCategory)) base.pricePoints.push(p);
    } else {
      base.schemes.push(scheme);
      base.rateCards.push({ ...clone(homeCard), rateCardId, schemeId: id, buckets });
      base.pricePoints.push(...points);
      base.discoveryResults.push({ ...clone(homeResult), schemeId: id, schemeName: scheme.name as string, schemeVersion: String(scheme.version ?? "1"), rateCardId, bucket: clone(buckets.find((b) => b.customerCategory === sel.customerCategory) ?? buckets[0] ?? {}) });
      known.add(id);
    }

    // The investor's default terms, each moved to a value this scheme accepts.
    const mo = pick(String(rec(rec(sel.depositTerms).maturityInstruction).instruction), f.mo) ?? "CREDIT_TO_LINKED_ACCOUNT";
    selections[id] = {
      schemeId: id,
      customerCategory: sel.customerCategory ?? "GENERAL",
      depositTerms: {
        principal: principalFor(rec(scheme.amountBounds), rec(rec(sel.depositTerms).principal)),
        tenure: clone(tenure),
        payoutFrequency: pf,
        maturityInstruction: { instruction: mo },
      },
      paymentMode: pick(base.investor.paymentMode, f.pay) ?? base.investor.paymentMode,
      kycMethod: f.kyc[0] ?? "ISSUER_HOSTED",
      nomination: nominationFor(base.investor.nomination, f, rec(caps.nomination).authenticationMethodsAccepted),
    };
    log.push(`Scheme ${f.id}${id !== f.id ? ` as ${id}` : ""}: ${JSON.stringify(tenure)} ${pf}, ${mo}, pay ${selections[id].paymentMode}, ${(selections[id].nomination.nominees as unknown[]).length} nominee(s)`);
  }

  // The investor side's default: the first unrestricted scheme.
  const first = input.schemes.find((s) => !s.restricted) ?? input.schemes[0];
  const chosen = first ? selections[schemeIds[first.id] as string] : undefined;
  if (chosen) {
    base.investor.selection = { schemeId: chosen.schemeId, customerCategory: chosen.customerCategory, depositTerms: clone(chosen.depositTerms) };
    base.investor.paymentMode = chosen.paymentMode;
    base.investor.nomination = clone(chosen.nomination);
  }
  return { fixtures: base, schemeIds, selections, log };
}

/** The inputs each investor-side step takes from its flow's scheme, under the step's own. */
function schemeInputs(action: string, s: SchemeSelection): Record<string, unknown> | null {
  switch (action) {
    case "quote_request":
      return { schemeId: s.schemeId, depositTerms: clone(s.depositTerms), customerCategory: s.customerCategory };
    case "application_create":
      return { maturityInstruction: clone(s.depositTerms.maturityInstruction) };
    case "nominee_register":
      return { nomination: clone(s.nomination) };
    case "payment_instruct":
      return { paymentMode: s.paymentMode };
    case "kyc_initiate":
      return { method: s.kycMethod };
    default:
      return null;
  }
}

/** A nomination of `count` nominees in `mode`, allocations summing to 100. */
function nominationOf(base: JsonObject, count: number, mode: string): JsonObject {
  const n = clone(base);
  const template = (Array.isArray(n.nominees) ? (n.nominees as JsonObject[]) : [])[0] ?? {};
  const share = Math.floor(100 / count);
  n.nominees = Array.from({ length: count }, (_, i) => ({
    ...clone(template),
    partyId: `PTY-${i + 2}`,
    name: `Nominee ${i + 1}`,
    nomineeAllocationPercent: i === 0 ? 100 - share * (count - 1) : share,
  }));
  n.mode = mode;
  return n;
}

// Unusual tenures for BOUND_TENURE: the first a scheme does not offer is the one sent.
const TENURE_CANDIDATES: JsonObject[] = [
  { duration: 7, unit: "YEAR" },
  { duration: 13, unit: "MONTH" },
  { duration: 400, unit: "DAY" },
  { duration: 11, unit: "YEAR" },
];

/**
 * A step the mock investor sends to an issuer under test so that it must be refused (or, in a
 * boundary block, accepted at the bound): the inputs that make it so and what refusal to expect.
 * Each is built from the flow's scheme as the engine holds it (its amount bounds, tenures and
 * nomination limits), so the message is wrong in exactly the way the step says.
 */
function refusalShape(st: GeneratedMessageStep, flow: GeneratedFlow, scheme: JsonObject | undefined, s: SchemeSelection): { inputs?: Record<string, unknown>; scenario?: Record<string, unknown> } | null {
  const bounds = rec(scheme?.amountBounds);
  // One step past a bound is one amount multiple (one rupee if none), so only the bound is broken.
  const unit = toPaise(rec(bounds.multiples).amount) ?? 100n;
  const at = (paise: bigint | null): Record<string, unknown> | null =>
    paise === null || paise <= 0n ? null : { depositTerms: { ...clone(s.depositTerms), principal: { ...rec(s.depositTerms.principal), amount: fromPaise(paise) } } };
  const min = toPaise(rec(bounds.min).amount);
  const max = toPaise(rec(bounds.max).amount);
  switch (st.block) {
    case "BOUND_MIN": {
      const inputs = at(st.raw ? (min === null ? null : min - unit) : min);
      return inputs ? { inputs, ...(st.raw ? { scenario: { expectRefusal: "AMOUNT_OUT_OF_BOUNDS" } } : {}) } : null;
    }
    case "BOUND_MAX": {
      const inputs = at(st.raw ? (max === null ? null : max + unit) : max);
      return inputs ? { inputs, ...(st.raw ? { scenario: { expectRefusal: "AMOUNT_OUT_OF_BOUNDS" } } : {}) } : null;
    }
    case "BOUND_MULT": {
      // Half a multiple above the minimum (50 paise with none declared): in bounds, not a multiple.
      const inputs = unit >= 2n && min !== null ? at(min + unit / 2n) : null;
      return inputs && st.raw ? { inputs, scenario: { expectRefusal: "PRODUCT" } } : null;
    }
    case "BOUND_TENURE": {
      const offered = Array.isArray(scheme?.tenureOptions) ? (scheme.tenureOptions as JsonObject[]) : [];
      const tenure = TENURE_CANDIDATES.find((t) => !offered.some((o) => same(o, t)));
      return tenure && st.raw ? { inputs: { depositTerms: { ...clone(s.depositTerms), tenure: clone(tenure) } }, scenario: { expectRefusal: "TENURE_NOT_AVAILABLE" } } : null;
    }
    case "NOMINEE_LIMIT": {
      const over = Number(flow.params.overLimit);
      if (!st.raw || !Number.isInteger(over) || over < 2) return null;
      return { inputs: { nomination: nominationOf(s.nomination, over, String(s.nomination.mode)) }, scenario: { expectRefusal: "NOMINEE_LIMIT_EXCEEDED" } };
    }
    case "NOMINEE_MODE": {
      const mode = flow.params.badMode;
      if (!st.raw || typeof mode !== "string") return null;
      const count = Math.max(1, (s.nomination.nominees as unknown[]).length);
      return { inputs: { nomination: nominationOf(s.nomination, count, mode) }, scenario: { expectRefusal: "NOMINATION_MODE_NOT_SUPPORTED" } };
    }
    case "PAY_REFUSED":
      return st.raw ? { scenario: { expectRefusal: "PAYMENT" } } : null;
    case "KYC_REFUSED":
      return st.raw ? { scenario: { expectRefusal: "ANY" } } : null;
    default:
      return null;
  }
}

/** What the mock issuer checks an investor app under test sends, per action: the flow's scheme and KYC method. */
function expectedRequest(action: string, inputs: Record<string, unknown>): Record<string, unknown> | null {
  if (action === "quote_request" && typeof inputs.schemeId === "string") return { schemeId: inputs.schemeId };
  if (action === "kyc_initiate" && typeof inputs.method === "string") return { method: inputs.method };
  return null;
}

/**
 * The flow with its scheme's terms on its investor-side steps. A step's own inputs win (a refusal
 * sends a bad mode on purpose), and a `{scheme}` id becomes the fixture's scheme id.
 *
 * With an investor app under test (`npRole` INVESTOR_APP) those steps are the app's, so the terms
 * also become `scenario.expectRequest`: the mock issuer reports a quote on another scheme, or KYC
 * by another method, as `journey.expected-request`. A refusal step (raw) is left as it is.
 */
export function withSchemeInputs(flow: GeneratedFlow, sf: SessionFixtures, npRole?: "INVESTOR_APP" | "DEPOSIT_ISSUER"): GeneratedFlow {
  // A shared flow has no scheme of its own; its steps use the one its rule gave it (`{scheme}`).
  const ruleScheme = flow.schemeId ?? (typeof flow.params.scheme === "string" ? flow.params.scheme : null);
  const id = ruleScheme ? sf.schemeIds[ruleScheme] : undefined;
  const s = id ? sf.selections[id] : undefined;
  if (!s) return flow;
  const steps = flow.steps.map((st) => {
    if (st.kind !== "message" || st.side !== "INV") return st;
    const own = { ...(st.inputs ?? {}) };
    if (own.schemeId === ruleScheme) own.schemeId = s.schemeId;
    // A no-nominee declaration must not be given the scheme's nomination.
    if (own.noNominee === true) return { ...st, inputs: own } as GeneratedMessageStep;
    const add = schemeInputs(st.action, s);
    if (!add) return Object.keys(own).length ? ({ ...st, inputs: own } as GeneratedMessageStep) : st;
    // An issuer under test: the mock investor sends this step, wrong on purpose where the step says so.
    const shape = npRole === "DEPOSIT_ISSUER" ? refusalShape(st, flow, sf.fixtures.schemes.find((x) => x.schemeId === s.schemeId), s) : null;
    if (shape) {
      return { ...st, inputs: { ...add, ...(shape.inputs ?? {}), ...own }, ...(shape.scenario || st.scenario ? { scenario: { ...(shape.scenario ?? {}), ...(st.scenario ?? {}) } } : {}) } as GeneratedMessageStep;
    }
    const inputs = { ...add, ...own };
    const expect = npRole === "INVESTOR_APP" && !st.raw ? expectedRequest(st.action, inputs) : null;
    // An expectRequest the block set itself wins.
    if (!expect || st.scenario?.expectRequest !== undefined) return { ...st, inputs } as GeneratedMessageStep;
    return { ...st, inputs, scenario: { ...(st.scenario ?? {}), expectRequest: expect } } as GeneratedMessageStep;
  });
  return { ...flow, steps };
}
