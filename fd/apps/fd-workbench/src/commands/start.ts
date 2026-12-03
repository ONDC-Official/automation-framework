/**
 * Starting the workbench from a command line: `npm run workbench` (the workbench alone) and
 * `npm run lab` (the workbench with fd-lab's developer tools plugged in) both come here.
 *
 * FD on the Beckn workbench: FD_WORKBENCH_REDIS (the website's shared Redis), FD_WORKBENCH_DB and
 * FD_WORKBENCH_DB_KEY (automation-db, for payloads and FD's build).
 */
import { join, resolve } from "node:path";
import type { Workbench, WorkbenchExtension } from "../server.ts";
import { startWorkbench } from "../server.ts";

export interface StartArgs {
  port?: string | undefined;
  host?: string | undefined;
  origin?: string | undefined;
  state?: string | undefined;
  http?: boolean | undefined;
}

/** Starts the workbench with `extensions`, prints where everything is, and stops cleanly on SIGINT/SIGTERM. */
export async function startFromCommandLine(values: StartArgs, extensions: WorkbenchExtension[] = [], lines: (wb: Workbench) => string[] = () => []): Promise<Workbench> {
  const stateDir = resolve(values.state ?? ".fd-workbench");
  const host = values.host ?? "127.0.0.1";
  const wb = await startWorkbench({
    stateDir,
    port: values.port ? Number(values.port) : 7443,
    host,
    ...(values.origin ? { publicOrigin: values.origin } : {}),
    insecureHttp: values.http ?? false,
    ...(process.env["FD_WORKBENCH_REDIS"]
      ? { workbench: { redisUrl: process.env["FD_WORKBENCH_REDIS"], ...(process.env["FD_WORKBENCH_DB"] ? { dbUrl: process.env["FD_WORKBENCH_DB"] } : {}), ...(process.env["FD_WORKBENCH_DB_KEY"] ? { dbApiKey: process.env["FD_WORKBENCH_DB_KEY"] } : {}) } }
      : {}),
    extensions,
  });
  console.log(`FD workbench — ONDC:FIS14:FD ${wb.routes.spec.version}, ${wb.routes.routes.length} actions`);
  console.log(`  origin    ${wb.origin}/`);
  for (const id of Object.values(wb.identities)) console.log(`  ${id.role.padEnd(15)} ${id.subscriberId}  ${id.uri}`);
  console.log(`  registry  ${wb.origin}/registry/v2.0/lookup`);
  if (wb.flows) console.log(`  workbench flows for the website at /control/workbench/*; Redis ${process.env["FD_WORKBENCH_REDIS"]}${process.env["FD_WORKBENCH_DB"] ? `, payloads to ${process.env["FD_WORKBENCH_DB"]}` : ""}`);
  if (wb.certPath) console.log(`  TLS       self-signed: ${wb.certPath}`);
  console.log(`  evidence  ${join(stateDir, "evidence.jsonl")}`);
  console.log(`  control   token ${process.env["FD_CONTROL_TOKEN"] !== undefined ? "from FD_CONTROL_TOKEN" : `in ${join(stateDir, "control-token")}`} (X-FD-Control-Token)`);
  for (const l of lines(wb)) console.log(`  ${l}`);
  if (!["127.0.0.1", "::1", "localhost"].includes(host)) {
    console.log(`  WARNING   bound to ${host}: the FD paths and the Registry lookup are reachable from the network; /control/* still needs the token`);
  }
  const stop = async () => {
    await wb.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return wb;
}
