/**
 * Phase 0: the flowgen pack (rules, skeletons, blocks) against the FD 0.1.4 spec, and the
 * pack files on disk against the code that writes them.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRecord } from "../src/index.js";
import { BLOCKS, isRunnerStep, PACK_VERSION, renderPackFiles, renderPackLock, reservedValues, RULES, SKELETONS } from "../src/flowgen/index.js";
import { SPEC, TABLE } from "./helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const PACK_DIR = resolve(here, "..", "pack", PACK_VERSION);
const ACTIONS = new Set(TABLE.routes.map((r) => r.action));
const schemas = (SPEC.components as Record<string, unknown>).schemas as Record<string, Record<string, unknown>>;

/** userInputs keys the engine reads (src/engine/investor.ts, issuer.ts). */
const ENGINE_INPUTS = new Set([
  "schemeId", "purpose", "purposes", "method", "paymentMode", "kycStatus", "noNominee", "nomination", "state", "rejectionCode", "refundTrigger", "refundState",
  "paymentState", "actionRequired", "isCorrection", "requote", "vkycRequested", "customerCategory", "depositTerms", "payoutFrequency", "eventType", "requestType", "schemeWithdrawn",
  "eligibilityStatus", "blockReason", // issuer.ts: on_eligibility_check drafts ETB_CONFIRMED or BLOCKED on request
]);

describe("flowgen pack, FD 0.1.4", () => {
  it("every message step names an action in the 0.1.4 route table", () => {
    const missing: string[] = [];
    for (const [id, b] of Object.entries(BLOCKS))
      for (const s of b.steps) if (!isRunnerStep(s) && !s.action.startsWith("{") && !ACTIONS.has(s.action)) missing.push(`${id}: ${s.action}`);
    expect(missing).toEqual([]);
  });

  it("every step input is a userInputs key the engine reads", () => {
    const unknown: string[] = [];
    for (const [id, b] of Object.entries(BLOCKS))
      for (const s of b.steps) if (!isRunnerStep(s)) for (const k of Object.keys(s.inputs ?? {})) if (!ENGINE_INPUTS.has(k)) unknown.push(`${id}.${s.action}: ${k}`);
    expect(unknown).toEqual([]);
  });

  it("every active KYC method has its KYC_<method> block", () => {
    const reserved = reservedValues(SPEC);
    const methods = (schemas.KycMethod?.enum as string[]).filter((m) => !reserved.has(m));
    expect(methods.length).toBeGreaterThan(0);
    for (const m of methods) expect(BLOCKS[`KYC_${m}`], m).toBeDefined();
  });

  it("every skeleton item resolves to a block or a skeleton", () => {
    const bad: string[] = [];
    for (const [id, sk] of Object.entries(SKELETONS))
      for (const it of sk.chain) {
        if (typeof it === "string") {
          if (!BLOCKS[it]) bad.push(`${id}: block ${it}`);
        } else if ("skeleton" in it) {
          if (!SKELETONS[it.skeleton]) bad.push(`${id}: skeleton ${it.skeleton}`);
        } else if (!it.block.includes("{") && !BLOCKS[it.block]) bad.push(`${id}: block ${it.block}`);
      }
    expect(bad).toEqual([]);
  });

  it("rule ids are unique, and every rule's skeleton exists", () => {
    const ids = RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of RULES) expect(SKELETONS[r.skeleton], `${r.id} → ${r.skeleton}`).toBeDefined();
    // instance-level overrides
    for (const s of ["nominee_mode", "refund_elig"]) expect(SKELETONS[s]).toBeDefined();
    expect(ids).toContain("R56");
    expect(ids).toContain("R57");
  });

  it("reserved values come from the spec: 0.1.4 activates partial withdrawal, NRI and minor", () => {
    const reserved = reservedValues(SPEC);
    expect(reserved.has("AA_MEDIATED")).toBe(true);
    expect(reserved.has("LIEN_MARK")).toBe(true);
    expect(reserved.has("PARTIAL_WITHDRAWAL")).toBe(false);
    expect(reserved.has("INDIVIDUAL_NRI")).toBe(false);
    expect(reserved.has("INDIVIDUAL_MINOR")).toBe(false);
  });

  it("0.1.4 nomination: SchemeCapabilities.nomination is required, with maxNominees at least 1", () => {
    const sc = schemas.SchemeCapabilities;
    expect(sc?.required).toContain("nomination");
    const props = schemas.NominationCapability?.properties;
    expect(isRecord(props) && isRecord(props.maxNominees) ? props.maxNominees.minimum : undefined).toBe(1);
    expect(isRecord(sc?.properties) && "nominationSupported" in sc.properties).toBe(false);
  });

  it("the pack on disk matches the code (run `npm run build && node scripts/build-pack.mjs`)", () => {
    const files = renderPackFiles();
    for (const [rel, text] of Object.entries(files)) {
      const p = join(PACK_DIR, rel);
      expect(existsSync(p), `${rel} missing`).toBe(true);
      expect(readFileSync(p, "utf8"), rel).toBe(text);
    }
    expect(readFileSync(join(PACK_DIR, "pack.lock"), "utf8")).toBe(renderPackLock(files));
  });
});
