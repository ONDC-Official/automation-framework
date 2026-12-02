/**
 * Runs certification scenarios against an issuer, with the workbench as the investor app.
 * Each scenario is a list of steps; a scenario stops at its first failed step. Callbacks are
 * awaited in the workbench's evidence log. Scenarios that move the business clock run only when
 * the issuer under test is the playground's own (`clock` given).
 */

import type { JsonObject } from "@ondc-fd/fd-edge";
import { loadCatalogue } from "./catalogue.ts";
import type { ScenarioInfo } from "./catalogue.ts";
import { Kit, isObj, obj, parse } from "./kit.ts";
import type { RunTarget, Scenario, ScenarioResult, Step, StepResult } from "./kit.ts";
import { SCENARIOS } from "./scenarios.ts";
export { Kit } from "./kit.ts";
export type { Endpoint, RunTarget, ScenarioResult, StepResult } from "./kit.ts";
export { runSweep } from "./sweep.ts";

/** Scenario 46, judged over everything the run exchanged with the issuer. */
function registeredCodes(k: Kit): StepResult {
  const seen: string[] = [];
  const wrong: string[] = [];
  const check = (err: JsonObject, where: string) => {
    if (!isObj(err) || typeof err["code"] !== "string") return;
    const code = err["code"] as string;
    seen.push(code);
    const c = k.t.codes.get(code);
    if (!c) wrong.push(`${code} (${where}) is not catalogued`);
    else if (c.class !== err["class"]) wrong.push(`${code} (${where}) has class ${String(err["class"])}, catalogued ${c.class}`);
    else if (c.reason && err["reason"] !== undefined && err["reason"] !== c.reason) wrong.push(`${code} (${where}) has reason ${String(err["reason"])}, catalogued ${c.reason}`);
  };
  for (const x of k.t.evidence.since(k.since)) {
    if (x.direction === "out" && x.url.startsWith(k.t.issuer.uri)) check(obj(parse(x.responseBody)["error"]), x.action ?? "?");
    if (x.direction === "in") check(obj(obj(parse(x.requestBody)["message"])["error"]), x.action ?? "?");
  }
  const distinct = [...new Set(seen)];
  return wrong.length === 0 && distinct.length > 0
    ? { name: "every code the issuer returned is catalogued, with its class and reason", ok: true, detail: `${seen.length} rejections, ${distinct.length} codes: ${distinct.sort().join(", ")}` }
    : { name: "every code the issuer returned is catalogued, with its class and reason", ok: false, detail: distinct.length === 0 ? "no rejection was seen to judge" : wrong.slice(0, 5).join("; ") };
}

/** Runs `numbers` (default: every scenario the runner can play) and returns a result per catalogue entry asked for. */
export async function runScenarios(target: RunTarget, numbers?: number[]): Promise<ScenarioResult[]> {
  const catalogue = loadCatalogue();
  const wanted = numbers ? catalogue.filter((s) => numbers.includes(s.number)) : catalogue;
  const kit = new Kit(target, target.evidence.since(0).length > 0 ? target.evidence.since(0).at(-1)!.seq : 0);
  const results: ScenarioResult[] = [];
  const base = (s: ScenarioInfo) => ({ number: s.number, section: s.section, text: s.text, coverage: s.coverage, note: s.note });

  for (const s of wanted) {
    if (s.number === 46) continue; // judged last, over the whole run
    const play = SCENARIOS[s.number];
    if (!play) {
      results.push({ ...base(s), outcome: "skipped", reason: s.coverage === "out-of-scope" ? "needs the ONDC gateway" : s.coverage === "investor-app" ? "needs a person to confirm the investor app's behaviour" : "not modelled yet", steps: [] });
      continue;
    }
    if (s.needsKnownPan && !target.knownPan) {
      results.push({ ...base(s), outcome: "skipped", reason: "needs a PAN the issuer under test holds a relationship for (knownPan)", steps: [] });
      continue;
    }
    if (s.needsClock && !target.clock) {
      results.push({ ...base(s), outcome: "skipped", reason: "moves the business clock: runs only against the playground's own issuer", steps: [] });
      continue;
    }
    const steps: StepResult[] = [];
    const step: Step = async (name, fn) => {
      try {
        steps.push({ name, ok: true, detail: await fn() });
      } catch (e) {
        steps.push({ name, ok: false, detail: (e as Error).message });
        throw e;
      }
    };
    try {
      await play(kit, step);
      results.push({ ...base(s), outcome: "pass", steps });
    } catch {
      results.push({ ...base(s), outcome: "fail", steps });
    } finally {
      if (s.needsClock) target.clock?.reset();
    }
  }

  const s46 = catalogue.find((s) => s.number === 46)!;
  if (wanted.includes(s46)) {
    const r = registeredCodes(kit);
    results.push({ ...base(s46), outcome: r.ok ? "pass" : "fail", steps: [r] });
  }
  return results.sort((a, b) => a.number - b.number);
}

/** The scenario numbers the runner can play. */
export const playable = (): number[] => [...Object.keys(SCENARIOS).map(Number), 46].sort((a, b) => a - b);
