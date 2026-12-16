/**
 * flowgen phase 1: declaration → flows → playground runner configs.
 *
 * - the sample declarations generate, deterministically, with no action or block missing;
 * - the declaration checks, including FD 0.1.4's nomination and partial-withdrawal rules;
 * - the compiled configs have the shape of the fixed flows they replace, and every fixed flow has
 *   a generated counterpart carrying its directive;
 * - every flow marked runnable plays to the end on two engines with no unexpected finding.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  ENGINE_FEATURES,
  FD_STEP_SCRIPTS,
  generateFlows,
  indexSpec,
  planFlow,
  RULES,
  SAMPLE_DECLARATIONS,
  type FdDeclaration,
  type GenerateResult,
  type PlaygroundFlowConfig,
} from "../src/flowgen/index.js";
import { playPlan } from "./flowplay.js";
import { Pair } from "./journey.js";
import { ROUTES, SPEC } from "./helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const FIXED_DIR = resolve(here, "fixtures/fixed-flows");
const FIXED: Record<string, PlaygroundFlowConfig> = Object.fromEntries(
  readdirSync(FIXED_DIR)
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => [f.replace(/\.yaml$/, ""), parse(readFileSync(resolve(FIXED_DIR, f), "utf8")) as PlaygroundFlowConfig]),
);

const gen = (d: unknown, role?: "INVESTOR_APP" | "DEPOSIT_ISSUER"): GenerateResult => generateFlows(role ? { spec: SPEC, declaration: d, role } : { spec: SPEC, declaration: d });
const RESULTS = Object.fromEntries(Object.entries(SAMPLE_DECLARATIONS).map(([k, d]) => [k, gen(d)])) as Record<string, GenerateResult>;
const clone = <T>(v: T): T => structuredClone(v);
const issuer = (): FdDeclaration => clone(SAMPLE_DECLARATIONS.issuer_full as FdDeclaration);
const scheme = (d: FdDeclaration, i: number): Record<string, unknown> => (d.schemes as Record<string, unknown>[])[i] as Record<string, unknown>;
const caps = (d: FdDeclaration, i: number): Record<string, unknown> => scheme(d, i).capabilities as Record<string, unknown>;

describe("generateFlows on the sample declarations", () => {
  for (const [name, r] of Object.entries(RESULTS)) {
    it(`${name}: generates with no finding and nothing missing`, () => {
      expect(r.findings).toEqual([]);
      expect(r.missing).toEqual([]);
      expect(r.ok).toBe(true);
      expect(r.flows.length).toBeGreaterThan(10);
      expect(r.flows.some((f) => f.runnable)).toBe(true);
    });

    it(`${name}: flow ids are unique and every flow has a runner config`, () => {
      const ids = r.flows.map((f) => f.flowId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(Object.keys(r.runnerConfigs).sort()).toEqual([...ids].sort());
      for (const id of ids) expect(id).toMatch(/^fdg_[a-z0-9_]+$/);
    });

    it(`${name}: is deterministic`, () => {
      expect(gen(SAMPLE_DECLARATIONS[name])).toEqual(r);
    });

    it(`${name}: every flow that is not runnable says what it waits on`, () => {
      for (const f of r.flows) expect(f.runnable).toBe(f.waitsOn.length === 0);
    });
  }

  it("an investor app gets the mock issuer's three schemes", () => {
    const r = RESULTS.investor_full as GenerateResult;
    expect(r.schemes.map((s) => s.id)).toEqual(["M-1", "M-2", "M-R"]);
    const mr = r.schemes[2];
    expect(mr?.restricted).toBe(true);
    expect(mr?.nomination).toEqual({ maxNominees: 1, modes: ["SIMULTANEOUS"] });
  });

  it("an undeclared group is reported as not tested and yields no flow", () => {
    const r = RESULTS.issuer_booking as GenerateResult;
    expect(r.skipped.join(" ")).toContain("Servicing");
    expect(r.flows.some((f) => f.blocks.some((b) => b.startsWith("SVC")))).toBe(false);
  });

  it("the pack and declaration hashes are carried", () => {
    const r = RESULTS.issuer_full as GenerateResult;
    expect(r.packSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.declarationSha256).toMatch(/^[0-9a-f]{64}$/);
    expect((RESULTS.issuer_booking as GenerateResult).declarationSha256).not.toBe(r.declarationSha256);
  });

  it("rule R58 covers cancellation during the video KYC window", () => {
    expect(RULES.some((r) => r.id === "R58")).toBe(true);
    expect((RESULTS.issuer_full as GenerateResult).flows.some((f) => f.id === "S-1/cancel-in-vkyc")).toBe(true);
  });
});

describe("declaration checks", () => {
  const errorsOf = (r: GenerateResult): string[] => r.findings.filter((f) => f.level === "error").map((f) => `${f.scope}: ${f.message}`);

  it("a role that is not the session's stops generation", () => {
    const r = gen(SAMPLE_DECLARATIONS.issuer_full, "INVESTOR_APP");
    expect(r.ok).toBe(false);
    expect(r.flows).toEqual([]);
    expect(errorsOf(r).join()).toContain("participant under test is INVESTOR_APP");
  });

  it("an unknown action group stops generation", () => {
    const d = issuer();
    d.participant.actionGroups.push("LENDING");
    const r = gen(d);
    expect(r.ok).toBe(false);
    expect(errorsOf(r)).toContain("Participant: unknown action group LENDING");
  });

  it("FD 0.1.4: a scheme without nomination is left out, the others still generate", () => {
    const d = issuer();
    delete caps(d, 1).nomination;
    const r = gen(d);
    expect(errorsOf(r).join()).toContain("Scheme S-2: capabilities.nomination is required");
    expect(r.ok).toBe(true);
    expect(r.skipped.join()).toContain("Scheme S-2");
    expect(r.flows.some((f) => f.schemeId === "S-2")).toBe(false);
    expect(r.flows.some((f) => f.schemeId === "S-1")).toBe(true);
  });

  it("FD 0.1.4: maxNominees must be 1 to 4 and modes known", () => {
    const d = issuer();
    caps(d, 0).nomination = { maxNominees: 5, modesSupported: ["JOINT"], authenticationMethodsAccepted: ["OTP"] };
    const errs = errorsOf(gen(d)).join("\n");
    expect(errs).toContain("maxNominees must be an integer from 1 to 4");
    expect(errs).toContain("unknown nomination mode JOINT");
  });

  it("FD 0.1.4: PARTIAL_WITHDRAWAL needs partialWithdrawal.allowed", () => {
    const d = issuer();
    delete scheme(d, 0).partialWithdrawal;
    expect(errorsOf(gen(d)).join()).toContain("PARTIAL_WITHDRAWAL listed, but partialWithdrawal.allowed is not true");
  });

  it("a reserved value is a warning and is left out", () => {
    const d = issuer();
    (caps(d, 0).servicingActionsSupported as string[]).push("LIEN_MARK");
    const r = gen(d);
    expect(r.findings.some((f) => f.level === "warning" && f.message.includes("LIEN_MARK is reserved"))).toBe(true);
    expect(r.schemes[0]?.svc).not.toContain("LIEN_MARK");
    expect(r.ok).toBe(true);
  });

  it("an issuer under test gets flows that differ with its declaration", () => {
    const d = issuer();
    caps(d, 0).vkycSequencing = "NOT_REQUIRED";
    delete caps(d, 0).vkycWindow;
    delete caps(d, 0).kycWaiverRule;
    const ids = gen(d).flows.map((f) => f.id);
    expect(ids).not.toContain("S-1/vkyc-missed");
    expect((RESULTS.issuer_full as GenerateResult).flows.map((f) => f.id)).toContain("S-1/vkyc-missed");
  });
});

describe("compiled runner configs", () => {
  const all = Object.values(RESULTS).flatMap((r) => Object.values(r.runnerConfigs));
  const fixedBooking = FIXED.fd_booking as PlaygroundFlowConfig;

  it("have the fixed flows' keys and scripts", () => {
    const fixedStep = fixedBooking.steps[0] as unknown as Record<string, unknown>;
    for (const c of all) {
      expect(Object.keys(c).sort()).toEqual(Object.keys(fixedBooking).sort());
      expect(c.meta.domain).toBe(fixedBooking.meta.domain);
      expect(c.meta.version).toBe(fixedBooking.meta.version);
      expect(c.transaction_data).toEqual(fixedBooking.transaction_data);
      for (const s of c.steps) {
        expect(Object.keys(s).sort()).toEqual(Object.keys(fixedStep).sort());
        expect(Object.keys(s.mock).sort()).toEqual(Object.keys(fixedStep.mock as object).sort());
        expect({ generate: s.mock.generate, validate: s.mock.validate, requirements: s.mock.requirements }).toEqual({
          generate: fixedBooking.steps[0]?.mock.generate,
          validate: fixedBooking.steps[0]?.mock.validate,
          requirements: fixedBooking.steps[0]?.mock.requirements,
        });
        expect(s.mock.generate).toBe(FD_STEP_SCRIPTS.generate);
      }
    }
  });

  it("every step is a route; ids count per api; callbacks answer the request before them", () => {
    for (const c of all) {
      const seen = new Map<string, number>();
      const ids = new Set<string>();
      for (const s of c.steps) {
        const route = ROUTES.get(s.api);
        const n = (seen.get(s.api) ?? 0) + 1;
        seen.set(s.api, n);
        expect(s.action_id).toBe(`${s.api}_${n}`);
        expect(s.owner).toBe(route.caller === "INVESTOR_APP" ? "BAP" : "BPP");
        expect(s.unsolicited).toBe(false);
        if (route.kind === "callback") {
          expect(s.responseFor, `${c.meta.flowId} ${s.action_id}`).not.toBeNull();
          expect(ids.has(s.responseFor as string)).toBe(true);
          expect((s.responseFor as string).replace(/_\d+$/, "")).toBe(route.inReplyTo);
        } else expect(s.responseFor).toBeNull();
        ids.add(s.action_id);
      }
    }
  });

  const step = (c: PlaygroundFlowConfig | undefined, id: string): PlaygroundFlowConfig["steps"][number] | undefined => c?.steps.find((s) => s.action_id === id);
  const fdScenarioOf = (c: PlaygroundFlowConfig | undefined, id: string): unknown => step(c, id)?.mock.defaultPayload.fdScenario;

  it("an investor app under test: the mock issuer's refusal sits on the callback, as in fd_quote_expired", () => {
    const c = (RESULTS.investor_booking as GenerateResult).runnerConfigs.fdg_fail_quote_expired;
    expect(fdScenarioOf(c, "application_confirm_1")).toBeUndefined();
    expect(fdScenarioOf(c, "on_application_confirm_1")).toEqual({ expectError: "FD-PRODUCT-0007" });
    expect(fdScenarioOf(c, "on_application_confirm_1")).toEqual(fdScenarioOf(FIXED.fd_quote_expired, "on_application_confirm_1"));
  });

  it("an issuer under test: the mock investor app's request carries the directive, as in fd_stale_version", () => {
    const c = (RESULTS.issuer_full as GenerateResult).runnerConfigs.fdg_refuse_stale;
    const s = c?.steps.find((x) => (x.mock.defaultPayload.fdScenario as { staleVersion?: unknown } | undefined)?.staleVersion);
    expect(s?.owner).toBe("BAP");
    expect(s?.responseFor).toBeNull();
    expect(s?.mock.defaultPayload.fdScenario).toMatchObject({ staleVersion: true, expectError: "FD-PROTOCOL-0011" });
  });

  it("a callback a block lists late is placed late, as in fd_out_of_order", () => {
    const c = (RESULTS.investor_booking as GenerateResult).runnerConfigs.fdg_fail_out_of_order as PlaygroundFlowConfig;
    const order = c.steps.map((s) => s.action_id);
    expect(order.indexOf("on_kyc_status_1")).toBeLessThan(order.indexOf("on_kyc_initiate_1"));
    expect(step(c, "on_kyc_initiate_1")?.responseFor).toBe("kyc_initiate_1");
    expect(fdScenarioOf(c, "on_kyc_initiate_1")).toMatchObject(fdScenarioOf(FIXED.fd_out_of_order, "on_kyc_initiate_1") as object);
  });

  it("a directive the mock cannot apply goes to the tester", () => {
    const r = RESULTS.investor_booking as GenerateResult;
    const s = r.runnerConfigs.fdg_fail_duplicate?.steps.find((x) => x.action_id === "application_create_2");
    expect(s?.mock.defaultPayload).toEqual({});
    expect(s?.description).toContain("[tester] send it with: retry=true");
    expect(r.notes.some((n) => n.flowId === "fdg_fail_duplicate")).toBe(true);
  });

  it("the generated booking runs the fixed fd_booking's messages in the same order", () => {
    const fixed = fixedBooking.steps.map((s) => s.api).filter((a) => a !== "application_read");
    for (const [k, id] of [
      ["investor_booking", "fdg_m_1_booking_a"],
      ["issuer_booking", "fdg_s_1_booking_a"],
    ] as const) {
      const got = (RESULTS[k] as GenerateResult).runnerConfigs[id]?.steps.map((s) => s.api) ?? [];
      let i = 0;
      for (const a of got) if (a === fixed[i]) i++;
      expect(i, `${id} misses ${fixed[i]}`).toBe(fixed.length);
    }
  });

  // Each fixed flow and the generated flow (for some sample) that replaces it.
  const REPLACES: [string, string][] = [
    ["fd_booking", "fdg_s_1_booking_a"],
    ["fd_quote_expired", "fdg_fail_quote_expired"],
    ["fd_replaced_quote_digest", "fdg_refuse_quote_digest"],
    ["fd_stale_version", "fdg_refuse_stale"],
    ["fd_out_of_order", "fdg_fail_out_of_order"],
    ["fd_redelivered_booking", "fdg_fail_redelivery"],
    ["fd_replayed_request", "fdg_fail_duplicate"],
    ["fd_party_conflict", "fdg_refuse_data_mismatch"],
    ["fd_vkyc_window_lapsed", "fdg_s_1_vkyc_missed"],
    ["fd_cancelled_after_funding", "fdg_s_1_cancel_in_vkyc"],
    ["fd_consent_withdrawn", "fdg_fail_consent"],
    ["fd_document_rejected", "fdg_fail_document_resubmit"],
    ["fd_answer_times", "fdg_check_answer_times"],
  ];
  it("every fixed flow has a generated counterpart", () => {
    expect(REPLACES.map(([f]) => f).sort()).toEqual(Object.keys(FIXED).sort());
    const generated = new Set(Object.values(RESULTS).flatMap((r) => r.flows.map((f) => f.flowId)));
    for (const [fixed, id] of REPLACES) expect(generated.has(id), `${fixed} → ${id}`).toBe(true);
  });
});

describe("generated flows play on two engines", () => {
  const idx = indexSpec(SPEC);
  for (const [name, r] of Object.entries(RESULTS)) {
    it(`${name}: every runnable flow plays to the end with no unexpected finding`, async () => {
      const failures: string[] = [];
      for (const f of r.flows.filter((x) => x.runnable)) {
        // Both engines get the session's fixtures, built from the declaration (phase 3): the
        // flow's scheme is the one quoted, priced and booked.
        const fx = r.fixtures?.fixtures;
        const pair = await Pair.create(fx ? { issuerFixtures: fx, appFixtures: fx } : {});
        const res = await playPlan(planFlow(f, idx), pair);
        const bad = res.findings.filter((x) => !x.expected);
        if (!res.completed) failures.push(`${f.flowId}: stopped at ${res.stoppedAt}: ${res.error}`);
        else if (bad.length) failures.push(`${f.flowId}: ${bad.map((b) => `${b.actionId} ${b.rule}`).join(", ")}`);
      }
      expect(failures).toEqual([]);
    }, 60_000);
  }

  it("ENGINE_FEATURES holds only what the engine does (each added once its flows play clean); the rest is listed, not hidden", () => {
    expect([...ENGINE_FEATURES].sort()).toEqual([
      "directive.fieldLimit",
      "directive.noConsent",
      "directive.refusal",
      "directive.undeclaredGroup",
      "engine.arithmetic",
      "engine.cancelAfterBooking",
      "engine.documents",
      "engine.eligibilityBlocked",
      "engine.grievance",
      "engine.kycOutcomes",
      "engine.lifecycle",
      "engine.resume",
      "engine.servicing",
      "engine.vkycAfterFunding",
      "engine.vkycBeforeFunding",
      "transport.badSignature",
      "transport.expiredTtl",
    ]);
  });
});

describe("selfPlayable (testing mode)", () => {
  it("marks flows with a deliberate deviation as not self-playable, and keeps the happy ones", async () => {
    const { generateFlows, SAMPLE_DECLARATIONS } = await import("../src/flowgen/index.js");
    const spec = (await import("node:fs")).readFileSync(new URL("./fixtures/ondc-fd-protocol.yaml", import.meta.url), "utf8");
    const r = generateFlows({ spec, role: "INVESTOR_APP", declaration: SAMPLE_DECLARATIONS.investor_booking! });
    const self = r.flows.filter((f) => f.runnable && f.selfPlayable).map((f) => f.flowId);
    const notSelf = r.flows.filter((f) => !f.selfPlayable).map((f) => f.flowId);
    expect(self.length).toBeGreaterThan(3);
    expect(self.some((id) => id.includes("booking"))).toBe(true);
    expect(notSelf.some((id) => id.includes("refuse"))).toBe(true);
    for (const f of r.flows.filter((x) => x.selfPlayable))
      expect(f.steps.some((s) => s.kind === "message" && (s.raw || (s.scenario && "expectRefusal" in s.scenario)))).toBe(false);
  });
});
