#!/usr/bin/env node
/**
 * fd-lab: the developer tools around the FD workbench. Nothing here is on the website's path.
 *
 *   node apps/fd-lab/src/cli.ts [start] [--port 7443] [--host …] [--origin …] [--state .fd-workbench] [--http]
 *                                       the workbench with the lab plugged in: the console at /, sending by hand,
 *                                       scenarios, sweep, the investor-app pack, the judge's report, the test clock
 *   node apps/fd-lab/src/cli.ts demo [--state …]   the built-in demo participant against a fresh workbench (23 checks)
 *   node apps/fd-lab/src/cli.ts scenarios [--only 17,34] [--report report.html]
 *                                       the certification scenarios against a fresh workbench's own issuer,
 *                                       and optionally the judge's report
 *   node apps/fd-lab/src/cli.ts keygen   a signing key pair for your app (libsodium Base64, as the Registry takes it)
 *   node apps/fd-lab/src/cli.ts sign --key <b64> --subscriber <id> --ukid <k> [--body <file>]
 *                                       an Authorization header for that body (stdin if no file; empty for a GET)
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { authorizationHeader, generateKeyPair } from "@ondc-fd/fd-signing";
import { coverageCounts, runScenarios } from "@ondc-fd/fd-scenarios";
import { judge, reportHtml } from "@ondc-fd/fd-judge";
import { runTarget, startFromCommandLine, startWorkbench } from "@ondc-fd/workbench";
import { runDemo } from "./commands/demo.ts";
import { labExtension } from "./lab.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: "string" },
    host: { type: "string" },
    origin: { type: "string" },
    state: { type: "string" },
    http: { type: "boolean", default: false },
    key: { type: "string" },
    subscriber: { type: "string" },
    ukid: { type: "string" },
    body: { type: "string" },
    only: { type: "string" },
    report: { type: "string" },
  },
});
const command = positionals[0] ?? "start";

if (command === "start") {
  await startFromCommandLine(values, [labExtension()], (wb) => [`console   ${wb.origin}/  (fd-lab; the control token is filled in for a browser on this machine)`]);
} else if (command === "keygen") {
  console.log(JSON.stringify(generateKeyPair(), null, 2));
  process.exit(0);
} else if (command === "sign") {
  if (!values.key || !values.subscriber || !values.ukid) {
    console.error("sign needs --key, --subscriber and --ukid");
    process.exit(2);
  }
  const body = values.body ? readFileSync(values.body, "utf8") : process.stdin.isTTY ? "" : readFileSync(0, "utf8");
  console.log(authorizationHeader({ body, privateKey: values.key, subscriberId: values.subscriber, uniqueKeyId: values.ukid }));
  process.exit(0);
} else if (command === "demo") {
  const stateDir = values.state ? resolve(values.state) : mkdtempSync(join(tmpdir(), "fd-workbench-demo-"));
  const wb = await startWorkbench({ stateDir, port: 0, callbackDelayMs: 100 });
  const results = await runDemo(wb, stateDir);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  — ${r.detail}` : ""}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed. Evidence: ${join(stateDir, "evidence.jsonl")}`);
  await wb.close();
  process.exit(failed === 0 ? 0 : 1);
} else if (command === "scenarios") {
  const stateDir = values.state ? resolve(values.state) : mkdtempSync(join(tmpdir(), "fd-workbench-scenarios-"));
  const wb = await startWorkbench({ stateDir, port: 0, callbackDelayMs: 100, realisationDelayMs: 300 });
  const only = values.only ? values.only.split(",").map((n) => Number(n.trim())) : undefined;
  const results = await runScenarios(runTarget({ ...wb.parts(), participants: () => [] }), only);
  const mark = { pass: "PASS", fail: "FAIL", skipped: "skip" } as const;
  for (const r of results) {
    if (r.outcome === "skipped" && !only) continue;
    console.log(`${mark[r.outcome]}  #${String(r.number).padStart(2)} [${r.coverage}] ${r.text.replace(/\*\*/g, "").slice(0, 100)}`);
    for (const s of r.steps) console.log(`        ${s.ok ? "✓" : "✗"} ${s.name}  — ${s.detail}`);
    if (r.outcome === "skipped") console.log(`        (${r.reason})`);
  }
  const ran = results.filter((r) => r.outcome !== "skipped");
  const failed = ran.filter((r) => r.outcome === "fail").length;
  const c = coverageCounts();
  console.log(`\n${ran.length - failed} of ${ran.length} scenarios passed.`);
  console.log(`Catalogue of 60: ${c.automated} automated, ${c.partial} partial, ${c["needs-feature"]} need a feature, ${c["investor-app"]} need a person (investor-app behaviour), ${c["out-of-scope"]} need the gateway.`);
  if (values.report) {
    const participant = wb.identities.DEPOSIT_ISSUER.subscriberId;
    const exchanges = wb.evidence.since(0);
    const verdict = judge({ exchanges, participant, role: "DEPOSIT_ISSUER", routes: wb.routes.routes, scenarios: results });
    writeFileSync(resolve(values.report), reportHtml({ verdict, exchanges, scenarios: results, specVersion: wb.routes.spec.version }));
    console.log(`Report (${verdict.verdict}): ${resolve(values.report)}`);
  }
  await wb.close();
  process.exit(failed === 0 ? 0 : 1);
} else {
  console.error(`unknown command ${command}`);
  process.exit(2);
}
