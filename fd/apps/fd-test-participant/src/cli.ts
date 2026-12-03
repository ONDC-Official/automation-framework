#!/usr/bin/env node
/**
 * FD test participant: plays the participant under test against the FD workbench.
 *
 *   node apps/fd-test-participant/src/cli.ts participant [--port 7444] [--workbench https://localhost:7443] [--state .participant] [--ui-port 7445]
 *                                                             the test participant (issuer and investor app), with its page at
 *                                                             http://localhost:7445; FD's flows from the config service
 *                                                             (CONFIG_SERVICE, default http://localhost:5556)
 *   node apps/fd-test-participant/src/cli.ts run --flow <id> --role investor-app|issuer [--manual] [--ui-port 7445]
 *                                                             start a run on the test participant, and follow it until done
 *   node apps/fd-test-participant/src/cli.ts next --run <id> [--ui-port 7445]
 *                                                             send a manual run's next step
 *   node apps/fd-test-participant/src/cli.ts drive [--state .participant]
 *                                                             make the pretend investor app send its requests to the workbench issuer
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { FlowConfig } from "@ondc-fd/workbench";
import { drive, startSampleParticipant } from "./sample-participant.ts";
import { ParticipantRuns } from "./participant-runs.ts";
import { startParticipantUi } from "./participant-ui.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: "string" },
    state: { type: "string" },
    workbench: { type: "string" },
    "ui-port": { type: "string" },
    flow: { type: "string" },
    role: { type: "string" },
    run: { type: "string" },
    manual: { type: "boolean", default: false },
  },
});
const command = positionals[0] ?? "participant";

if (command === "participant") {
  const stateDir = resolve(values.state ?? ".participant");
  try {
    const tokenFile = resolve(".fd-workbench", "control-token");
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
    // FD's flows, from its build, as the website gets them.
    const configService = (process.env["CONFIG_SERVICE"] ?? "http://localhost:5556").replace(/\/+$/, "");
    const flowSource = `${configService}/ui/flow?domain=ONDC:FIS14:FD&version=0.1.4&usecase=FIXED%20DEPOSIT`;
    let flows: FlowConfig[];
    try {
      const r = await fetch(flowSource);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      flows = ((await r.json()) as { data: { flows: FlowConfig[] } }).data.flows;
    } catch (e) {
      throw new Error(`cannot load FD's flows from the config service (${flowSource}): ${(e as Error).message}. Set CONFIG_SERVICE to its URL.`);
    }
    // Each step's directive (what it does differently), from the build of fd/spec: the config service's flows carry none.
    const { buildFd } = await import("../../../tools/fd-build/src/build.ts");
    const { loadRouteTable } = await import("@ondc-fd/fd-routes");
    const { loadTemplates } = await import("@ondc-fd/fd-templates");
    const { directivesOf, withDirectives } = await import("@ondc-fd/workbench");
    const built = buildFd(fileURLToPath(new URL("../../../spec", import.meta.url)), loadRouteTable().routes, loadTemplates()).build;
    flows = withDirectives(flows, directivesOf(built["x-flows"] as unknown[]));
    const runs = new ParticipantRuns({ parts: np.parts(), routes: np.routes.routes, flows, workbenchIssuer: registration.workbenchIssuer, ...(registration.workbenchIndex ? { workbenchIndex: registration.workbenchIndex } : {}) });
    const ui = await startParticipantUi({ runs, registration, port: values["ui-port"] ? Number(values["ui-port"]) : 7445, flowSource });
    const forRole = (tag: string) => flows.filter((f) => f.tags?.includes(tag)).length;
    console.log(`\n  Test participant page: ${ui.url}   (${flows.length} FD flows: ${forRole("INVESTOR-UNDER-TEST")} for the investor app, ${forRole("ISSUER-UNDER-TEST")} for the issuer)`);
    console.log("  Or from a terminal: npm run participant:run -- --flow fd_booking --role investor-app");
    const stop = async () => {
      ui.server.close();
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
} else if (command === "run" || command === "next") {
  const base = `http://localhost:${values["ui-port"] ?? "7445"}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }).catch(() => {
      throw new Error(`the test participant is not running at ${base}: start it with npm run participant`);
    });
    const j = (await r.json()) as JsonObject;
    if (!r.ok) throw new Error(String(j["error"]));
    return j;
  };
  type View = { id: string; state: string; next?: { key: string; yours: boolean; waitingFor?: string }; errors: string[]; steps: { actionId: string; status: string }[] };
  try {
    let view: View;
    if (command === "next") {
      if (!values.run) throw new Error("next needs --run <id>");
      view = (await call("POST", `/api/runs/${values.run}/next`)) as unknown as View;
    } else {
      if (!values.flow || !values.role) throw new Error("run needs --flow <id> and --role investor-app|issuer");
      const role = values.role === "issuer" ? "DEPOSIT_ISSUER" : values.role === "investor-app" ? "INVESTOR_APP" : undefined;
      if (!role) throw new Error("--role is investor-app or issuer");
      view = (await call("POST", "/api/runs", { flowId: values.flow, role, auto: !values.manual })) as unknown as View;
      console.log(`Run ${view.id}: ${values.flow} as ${values.role}.`);
      console.log(role === "INVESTOR_APP" ? "Start the same flow on the website first; this app then sends its requests." : "Now start the same flow on the website; this issuer answers the workbench's requests.");
      if (values.manual) console.log(`Send each of your steps with: npm run participant:next -- --run ${view.id}`);
    }
    // Follow it, printing each step as it completes.
    const shown = new Set<string>();
    for (;;) {
      for (const s of view.steps) if (s.status === "COMPLETE" && !shown.has(s.actionId)) {
        shown.add(s.actionId);
        console.log(`  ✔ ${s.actionId}`);
      }
      for (const e of view.errors) console.log(`  ✖ ${e}`);
      if (view.state === "done") {
        console.log("Flow complete.");
        break;
      }
      if (values.manual || command === "next") {
        if (view.next) console.log(`Next: ${view.next.key} (${view.next.yours ? (view.next.waitingFor ?? "your step") : "the workbench's step"})`);
        break;
      }
      if (view.errors.length) process.exit(1);
      await new Promise((r) => setTimeout(r, 500));
      view = (await call("GET", `/api/runs/${view.id}`)) as unknown as View;
    }
    process.exit(0);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
} else {
  console.error(`unknown command ${command}`);
  process.exit(2);
}
