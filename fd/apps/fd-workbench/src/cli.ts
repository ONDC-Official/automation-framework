#!/usr/bin/env node
/**
 * FD workbench: FD's api-service, mock service and report service for the website, and FD's
 * counterparty (issuer, index, investor app) with a mock Registry.
 *
 *   node apps/fd-workbench/src/cli.ts [start] [--port 7443] [--host 127.0.0.1] [--origin https://…] [--state .fd-workbench] [--http]
 *
 * The developer tools (console, sending by hand, demo, scenarios, keygen, sign) are apps/fd-lab/src/cli.ts;
 * the test participant (participant, run, next, drive) is apps/fd-test-participant/src/cli.ts.
 */
import { parseArgs } from "node:util";
import { startFromCommandLine } from "./commands/start.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: "string" },
    host: { type: "string" },
    origin: { type: "string" },
    state: { type: "string" },
    http: { type: "boolean", default: false },
  },
});
const command = positionals[0] ?? "start";

if (command === "start") {
  await startFromCommandLine(values, [], () => ["developer console: npm run lab (apps/fd-lab), not part of the workbench"]);
} else {
  const moved = ["demo", "scenarios", "keygen", "sign"].includes(command);
  console.error(moved ? `${command} is in fd-lab now: npm run lab:${command}` : `unknown command ${command}`);
  process.exit(2);
}
