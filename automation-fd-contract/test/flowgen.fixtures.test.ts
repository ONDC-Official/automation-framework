/**
 * Phase 3: the engine's fixtures built from the declaration. Every scheme the rules saw is priced
 * with the terms the investor side books it with, the mock schemes carry their own ids, and each
 * flow's investor-side steps carry its scheme's terms.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isPrice, priceFor } from "../src/engine/pricing.js";
import { generateFlows, indexSpec, MOCK_SCHEME_IDS, planFlow, SAMPLE_DECLARATIONS, type GenerateResult, type GeneratedFlow } from "../src/flowgen/index.js";
import { playPlan } from "./flowplay.js";
import { Pair } from "./journey.js";
import { SPEC } from "./helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const HARNESS = resolve(here, "../../fd-harness/data/declarations");
const harness = (name: string): unknown => JSON.parse(readFileSync(resolve(HARNESS, `${name}.json`), "utf8"));

const gen = (d: unknown): GenerateResult => generateFlows({ spec: SPEC, declaration: d });

describe("fixturesFor", () => {
  for (const [name, d] of Object.entries(SAMPLE_DECLARATIONS)) {
    it(`${name}: every scheme is priced with the terms the investor side books it with`, () => {
      const r = gen(d);
      const sf = r.fixtures;
      expect(sf).not.toBeNull();
      for (const s of r.schemes) {
        const id = sf!.schemeIds[s.id] as string;
        const sel = sf!.selections[id]!;
        const price = priceFor(sf!.fixtures, id, sel.depositTerms, sel.customerCategory);
        expect(isPrice(price), `${s.id}: ${JSON.stringify(price)}`).toBe(true);
        expect(s.pay).toContain(sel.paymentMode);
        expect((sel.nomination.nominees as unknown[]).length).toBeLessThanOrEqual(s.nomination.maxNominees);
      }
    });
  }

  it("an investor app under test: the mock schemes carry their own ids and capabilities", () => {
    const r = gen(SAMPLE_DECLARATIONS.investor_full);
    const fx = r.fixtures!.fixtures;
    for (const [fact, id] of Object.entries(MOCK_SCHEME_IDS)) {
      const scheme = fx.schemes.find((s) => s.schemeId === id);
      expect(scheme, fact).toBeDefined();
      expect(fx.discoveryResults.some((x) => x.schemeId === id)).toBe(true);
    }
    const mr = fx.schemes.find((s) => s.schemeId === MOCK_SCHEME_IDS["M-R"]) as Record<string, any>;
    expect(mr.capabilities.nomination.maxNominees).toBe(1);
    expect(mr.capabilities.vkycSequencing).toBe("NOT_REQUIRED");
    expect(mr.capabilities.paymentModesAccepted).toHaveLength(1);
    const m2 = fx.schemes.find((s) => s.schemeId === MOCK_SCHEME_IDS["M-2"]) as Record<string, any>;
    expect(m2.capabilities.vkycSequencing).toBe("BEFORE_FUNDING");
  });

  it("the harness issuer: its one scheme, one nominee at 100 %, UPI, issuer-hosted KYC", () => {
    const r = gen(harness("harness_issuer"));
    const sel = r.fixtures!.selections["SCH-EXBANK-REGULAR-001"]!;
    expect(sel.paymentMode).toBe("UPI");
    expect(sel.kycMethod).toBe("ISSUER_HOSTED");
    expect(sel.depositTerms.maturityInstruction).toEqual({ instruction: "CREDIT_TO_LINKED_ACCOUNT" });
    expect(sel.depositTerms.payoutFrequency).toBe("CUMULATIVE");
    const nominees = sel.nomination.nominees as Record<string, unknown>[];
    expect(nominees).toHaveLength(1);
    expect(nominees[0]!.nomineeAllocationPercent).toBe(100);
  });

  it("each flow's investor-side steps carry its scheme's terms; a step's own inputs win", () => {
    const r = gen(SAMPLE_DECLARATIONS.investor_full);
    const sf = r.fixtures!;
    for (const f of r.flows) {
      for (const st of f.steps) {
        if (st.kind !== "message" || st.side !== "INV" || st.action !== "quote_request" || st.inputs?.requote) continue;
        expect(Object.values(sf.schemeIds)).toContain(st.inputs?.schemeId);
      }
    }
    const refused = r.flows.flatMap((f) => f.steps).find((s) => s.kind === "message" && s.action === "payment_instruct" && s.raw);
    if (refused && refused.kind === "message") expect(r.schemes.flatMap((s) => s.pay)).not.toContain(refused.inputs?.paymentMode);
  });
});

describe("the mock issuer checks the app sends what the flow asks for (phase 3c)", () => {
  const r = gen(SAMPLE_DECLARATIONS.investor_full);
  const fx = r.fixtures!.fixtures;
  const mr = r.flows.find((f) => f.flowId === "fdg_m_r_respect")!;
  const idx = indexSpec(SPEC);
  /** The flow with the app's own input on one step changed, its expectation kept. */
  const appSends = (flow: GeneratedFlow, action: string, inputs: Record<string, unknown>): GeneratedFlow => ({
    ...flow,
    steps: flow.steps.map((st) => (st.kind === "message" && st.action === action && st.side === "INV" ? { ...st, inputs: { ...st.inputs, ...inputs } } : st)),
  });
  const play = async (flow: GeneratedFlow) => playPlan(planFlow(flow, idx), await Pair.create({ issuerFixtures: fx, appFixtures: fx }));

  it("M-R's quote and KYC steps carry the expectation", () => {
    const quote = mr.steps.find((s) => s.kind === "message" && s.action === "quote_request");
    const kyc = mr.steps.find((s) => s.kind === "message" && s.action === "kyc_initiate");
    expect(quote?.kind === "message" && quote.scenario?.expectRequest).toEqual({ schemeId: MOCK_SCHEME_IDS["M-R"] });
    expect(kyc?.kind === "message" && kyc.scenario?.expectRequest).toEqual({ method: r.schemes.find((s) => s.id === "M-R")!.kyc[0] });
  });

  it("an app that follows the flow: no finding", async () => {
    const res = await play(mr);
    expect(res.completed).toBe(true);
    expect(res.findings.filter((f) => !f.expected)).toEqual([]);
  });

  it("an app that quotes another scheme in the M-R flow: journey.expected-request", async () => {
    const res = await play(appSends(mr, "quote_request", { schemeId: "SCH-EXBANK-REGULAR-001" }));
    const hit = res.findings.filter((f) => f.rule === "journey.expected-request");
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatchObject({ actionId: "quote_request_1", by: "issuer" });
    expect(hit[0]!.detail).toContain(MOCK_SCHEME_IDS["M-R"]);
  });

  it("an app that uses a KYC method M-R does not accept: flagged and refused", async () => {
    const other = r.schemes.find((s) => s.id === "M-1")!.kyc.find((k) => !r.schemes.find((s) => s.id === "M-R")!.kyc.includes(k));
    expect(other).toBeDefined();
    const res = await play(appSends(mr, "kyc_initiate", { method: other }));
    expect(res.findings.some((f) => f.rule === "journey.expected-request" && f.actionId === "kyc_initiate_1")).toBe(true);
    expect(res.findings).toContainEqual(expect.objectContaining({ actionId: "kyc_initiate_1", by: "issuer", detail: `KYC method ${other} is not accepted on this scheme` }));
  });
});


describe("every refusal the mock sends is judged (phase 3)", () => {
  const all: Record<string, unknown> = { ...SAMPLE_DECLARATIONS, harness_issuer: harness("harness_issuer"), harness_investor: harness("harness_investor") };
  const JUDGED = ["expectRefusal", "expectError", "badSignature", "expiredTtl", "undeclaredGroup", "fieldLimit"];
  for (const [name, d] of Object.entries(all)) {
    it(`${name}: a raw step the mock sends carries a refusal expectation, so a participant that accepts it is caught`, () => {
      const r = gen(d);
      const npSide = r.role === "INVESTOR_APP" ? "INV" : "ISS";
      const unjudged = r.flows.flatMap((f) =>
        f.steps.filter((s) => s.kind === "message" && s.raw && s.side !== npSide && !JUDGED.some((k) => k in (s.scenario ?? {}))).map((s) => `${f.flowId}: ${s.kind === "message" ? s.action : ""}`),
      );
      expect(unjudged).toEqual([]);
    });
  }

  it("the harness issuer's boundary flow sends each amount and tenure wrong in the way its step says", () => {
    const r = gen(harness("harness_issuer"));
    const f = r.flows.find((x) => x.flowId.endsWith("_boundary"))!;
    const sent = f.steps.filter((s) => s.kind === "message" && s.action === "quote_request" && /^BOUND/.test(s.block)) as any[];
    expect(sent.map((s) => [s.block, s.raw === true, s.scenario?.expectRefusal ?? null, s.inputs.depositTerms.principal.amount])).toEqual([
      ["BOUND_MIN", false, null, "10000.00"],
      ["BOUND_MIN", true, "AMOUNT_OUT_OF_BOUNDS", "9000.00"],
      ["BOUND_MAX", false, null, "20000000.00"],
      ["BOUND_MAX", true, "AMOUNT_OUT_OF_BOUNDS", "20001000.00"],
      ["BOUND_MULT", true, "PRODUCT", "10500.00"],
      ["BOUND_TENURE", true, "TENURE_NOT_AVAILABLE", "500000.00"],
    ]);
    expect(sent[5].inputs.depositTerms.tenure).toEqual({ duration: 7, unit: "YEAR" });
  });
});

describe("fixture schemes' premature-withdrawal terms", () => {
  it("are in one form: bands or a single band, never both (PrematureWithdrawalTerms allOf)", async () => {
    const { SAMPLE_DECLARATIONS, generateFlows } = await import("../src/flowgen/index.js");
    const spec = (await import("node:fs")).readFileSync(new URL("./fixtures/ondc-fd-protocol.yaml", import.meta.url), "utf8");
    for (const [name, declaration] of Object.entries(SAMPLE_DECLARATIONS)) {
      const r = generateFlows({ spec, role: (declaration as any).participant.role, declaration });
      const schemes = (r.fixtures as any)?.fixtures?.schemes ?? [];
      expect(schemes.length).toBeGreaterThan(0);
      for (const s of schemes) {
        const pw = s.prematureWithdrawal ?? {};
        const single = ["rateApplicable", "penaltyBasis", "penaltyValue"].some((k) => k in pw);
        expect([name, s.schemeId, "bands" in pw && single]).toEqual([name, s.schemeId, false]);
      }
    }
  });
});
