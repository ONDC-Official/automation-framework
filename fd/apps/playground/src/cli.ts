#!/usr/bin/env node
/**
 * FD playground.
 *
 *   node apps/playground/src/cli.ts [start] [--port 7443] [--host 127.0.0.1] [--origin https://…] [--state .playground] [--http]
 *   node apps/playground/src/cli.ts demo [--state …]          run the built-in demo participant against a fresh playground
 *   node apps/playground/src/cli.ts keygen                    a signing key pair for your app (libsodium Base64, as the Registry takes it)
 *   node apps/playground/src/cli.ts sign --key <b64> --subscriber <id> --ukid <k> [--body <file>]
 *                                                             an Authorization header for that body (stdin if no file; empty for a GET)
 */
import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { authorizationHeader, generateKeyPair } from "@ondc-fd/fd-wire";
import { runDemo } from "./demo.ts";
import { startPlayground } from "./playground.ts";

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

if (command === "start") {
  const stateDir = resolve(values.state ?? ".playground");
  const pg = await startPlayground({
    stateDir,
    port: values.port ? Number(values.port) : 7443,
    host: values.host ?? "127.0.0.1",
    ...(values.origin ? { publicOrigin: values.origin } : {}),
    insecureHttp: values.http ?? false,
  });
  console.log(`FD playground — ONDC:FIS14:FD ${pg.routes.spec.version}, ${pg.routes.routes.length} actions`);
  console.log(`  console   ${pg.origin}/`);
  for (const id of Object.values(pg.identities)) console.log(`  ${id.role.padEnd(15)} ${id.subscriberId}  ${id.uri}`);
  console.log(`  registry  ${pg.origin}/registry/v2.0/lookup`);
  if (pg.certPath) console.log(`  TLS       self-signed: ${pg.certPath}`);
  console.log(`  evidence  ${join(stateDir, "evidence.jsonl")}`);
  const stop = async () => {
    await pg.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} else if (!["keygen", "sign", "demo"].includes(command)) {
  console.error(`unknown command ${command}`);
  process.exit(2);
}
