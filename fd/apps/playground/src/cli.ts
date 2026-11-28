#!/usr/bin/env node
/**
 * FD playground.
 *
 *   node apps/playground/src/cli.ts [start] [--port 7443] [--host 127.0.0.1] [--origin https://…] [--state .playground] [--http]
 *   node apps/playground/src/cli.ts demo [--state …]          run the built-in demo participant against a fresh playground
 *   node apps/playground/src/cli.ts scenarios [--only 17,34] [--report report.html]
 *                                                             run the certification scenarios against a fresh playground's own issuer,
 *                                                             and optionally write the judge's report
 *   node apps/playground/src/cli.ts participant [--port 7444] [--workbench https://localhost:7443] [--state .participant]
 *                                                             a pretend participant (issuer and investor app) to register with the workbench
 *   node apps/playground/src/cli.ts drive [--state .participant]
 *                                                             make the pretend investor app send its requests to the workbench issuer
 *   node apps/playground/src/cli.ts keygen                    a signing key pair for your app (libsodium Base64, as the Registry takes it)
 *   node apps/playground/src/cli.ts sign --key <b64> --subscriber <id> --ukid <k> [--body <file>]
 *                                                             an Authorization header for that body (stdin if no file; empty for a GET)
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { authorizationHeader, generateKeyPair } from "@ondc-fd/fd-wire";
import { runDemo } from "./demo.ts";
import { coverageCounts, runScenarios } from "@ondc-fd/fd-scenarios";
import { scenarioTarget } from "./scenarios.ts";
import { ErrorCodes, loadErrorCatalogue } from "@ondc-fd/fd-errors";
import { judge, reportHtml } from "@ondc-fd/fd-judge";
import { writeFileSync } from "node:fs";
import type { JsonObject } from "@ondc-fd/fd-edge";
import { startPlayground } from "./playground.ts";
import { drive, startSampleParticipant } from "./participant.ts";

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
    workbench: { type: "string" },
  },
});
const command = positionals[0] ?? "start";

if (command === "keygen") {
  console.log(JSON.stringify(generateKeyPair(), null, 2));
  process.exit(0);
}

if (command === "sign") {
  if (!values.key || !values.subscriber || !values.ukid) {
    console.error("sign needs --key, --subscriber and --ukid");
    process.exit(2);
  }
  const body = values.body ? readFileSync(values.body, "utf8") : process.stdin.isTTY ? "" : readFileSync(0, "utf8");
  console.log(authorizationHeader({ body, privateKey: values.key, subscriberId: values.subscriber, uniqueKeyId: values.ukid }));
  process.exit(0);
}

if (command === "demo") {
  const stateDir = values.state ? resolve(values.state) : mkdtempSync(join(tmpdir(), "fd-playground-demo-"));
  const pg = await startPlayground({ stateDir, port: 0, callbackDelayMs: 100 });
  const results = await runDemo(pg, stateDir);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  — ${r.detail}` : ""}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed. Evidence: ${join(stateDir, "evidence.jsonl")}`);
  await pg.close();
  process.exit(failed === 0 ? 0 : 1);
}

if (command === "scenarios") {
  const stateDir = values.state ? resolve(values.state) : mkdtempSync(join(tmpdir(), "fd-playground-scenarios-"));
  const pg = await startPlayground({ stateDir, port: 0, callbackDelayMs: 100, realisationDelayMs: 300 });
  const codes = new ErrorCodes(loadErrorCatalogue(undefined, pg.routes.spec.sha256));
  const only = values.only ? values.only.split(",").map((n) => Number(n.trim())) : undefined;
  const results = await runScenarios(scenarioTarget({ edge: pg.edge, evidence: pg.evidence, simulator: pg.simulator, codes, registry: pg.registry, clock: pg.clock, identities: pg.identities, participants: () => [], ...(pg.issuer.workedPan ? { knownPan: pg.issuer.workedPan } : {}) }), only);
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
    const participant = pg.identities.DEPOSIT_ISSUER.subscriberId;
    const exchanges = pg.evidence.since(0);
    const verdict = judge({ exchanges, participant, role: "DEPOSIT_ISSUER", routes: pg.routes.routes, scenarios: results });
    writeFileSync(resolve(values.report), reportHtml({ verdict, exchanges, scenarios: results, specVersion: pg.routes.spec.version }));
    console.log(`Report (${verdict.verdict}): ${resolve(values.report)}`);
  }
  await pg.close();
  process.exit(failed === 0 ? 0 : 1);
}

if (command === "start") {
  const stateDir = resolve(values.state ?? ".playground");
  const pg = await startPlayground({
    stateDir,
    port: values.port ? Number(values.port) : 7443,
    host: values.host ?? "127.0.0.1",
    ...(values.origin ? { publicOrigin: values.origin } : {}),
    insecureHttp: values.http ?? false,
    // FD on the Beckn workbench: the website's shared Redis, and automation-db for payloads.
    ...(process.env["FD_WORKBENCH_REDIS"]
      ? { workbench: { redisUrl: process.env["FD_WORKBENCH_REDIS"], ...(process.env["FD_WORKBENCH_DB"] ? { dbUrl: process.env["FD_WORKBENCH_DB"] } : {}), ...(process.env["FD_WORKBENCH_DB_KEY"] ? { dbApiKey: process.env["FD_WORKBENCH_DB_KEY"] } : {}) } }
      : {}),
  });
  console.log(`FD playground — ONDC:FIS14:FD ${pg.routes.spec.version}, ${pg.routes.routes.length} actions`);
  console.log(`  console   ${pg.origin}/`);
  for (const id of Object.values(pg.identities)) console.log(`  ${id.role.padEnd(15)} ${id.subscriberId}  ${id.uri}`);
  console.log(`  registry  ${pg.origin}/registry/v2.0/lookup`);
  if (pg.workbench) console.log(`  workbench flows for the website at /control/workbench/*; Redis ${process.env["FD_WORKBENCH_REDIS"]}${process.env["FD_WORKBENCH_DB"] ? `, payloads to ${process.env["FD_WORKBENCH_DB"]}` : ""}`);
  if (pg.certPath) console.log(`  TLS       self-signed: ${pg.certPath}`);
  console.log(`  evidence  ${join(stateDir, "evidence.jsonl")}`);
  console.log(`  control   token ${process.env["FD_CONTROL_TOKEN"] !== undefined ? "from FD_CONTROL_TOKEN" : `in ${join(stateDir, "control-token")}`} (X-FD-Control-Token); the console on this machine has it already`);
  if (!["127.0.0.1", "::1", "localhost"].includes(values.host ?? "127.0.0.1")) {
    console.log(`  WARNING   bound to ${values.host}: the FD paths and the Registry lookup are reachable from the network; /control/* still needs the token`);
  }
  const stop = async () => {
    await pg.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} else if (command === "participant") {
  const stateDir = resolve(values.state ?? ".participant");
  try {
    const tokenFile = resolve(".playground", "control-token");
    const workbenchToken = process.env["FD_CONTROL_TOKEN"] ?? (existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : undefined);
    const { np, registration } = await startSampleParticipant({ workbench: values.workbench ?? "https://localhost:7443", stateDir, port: values.port ? Number(values.port) : 7444, ...(workbenchToken ? { workbenchToken } : {}) });
    console.log(`Pretend FD participant at ${np.origin}, trusting the workbench at ${registration.workbench}`);
    console.log(workbenchToken ? "Both roles are in the workbench's Registry. In the website's Scenario Testing, give the Subscriber URL of the role to test.\n" : "Register one of its roles with the workbench (POST /control/participants): these are its Registry entries.\n");
    for (const c of registration.cards) {
      console.log(`  ── ${c.role === "DEPOSIT_ISSUER" ? "Deposit issuer (BPP)" : "Investor app (BAP)"} ──`);
      console.log(`  Subscriber URL      ${c.subscriber_url}`);
      console.log(`  Subscriber ID       ${c.subscriber_id}`);
      console.log(`  Unique key ID       ${c.ukId}`);
      console.log(`  Signing public key  ${c.signing_public_key}`);
      if (c.knownPan) console.log(`  Known PAN           ${c.knownPan}   (for runs: a PAN the issuer holds a relationship for)`);
      console.log(`  Declaration         ${JSON.stringify(c.declaration)}\n`);
    }
    console.log(`  All of it, as JSON: ${join(stateDir, "registration.json")}`);
    console.log("  During an investor-app run, send the app's requests with: npm run participant:drive");
    const stop = async () => {
      await np.close();
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
} else if (command === "drive") {
  try {
    const r = await drive(resolve(values.state ?? ".participant"));
    const steps = (r["steps"] as { name: string; ok: boolean; detail: string }[]) ?? [];
    for (const s of steps) console.log(`  ${s.ok ? "✔" : "✖"} ${s.name}${s.ok ? "" : `: ${s.detail}`}`);
    console.log(`${steps.filter((s) => s.ok).length}/${steps.length} requests answered as expected by ${String((r["issuer"] as JsonObject | undefined)?.["subscriberId"] ?? "the workbench issuer")}`);
    process.exit(steps.every((s) => s.ok) ? 0 : 1);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
} else if (!["keygen", "sign", "demo", "scenarios"].includes(command)) {
  console.error(`unknown command ${command}`);
  process.exit(2);
}
