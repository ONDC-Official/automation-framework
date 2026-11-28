#!/usr/bin/env node
/**
 * The independent FD harness.
 *
 *   node apps/harness/src/cli.ts [--target https://localhost:7443] [--secure]
 *
 * Runs the investor-app journey against an FD playground. It talks to the playground only over
 * HTTP: `/control/info` for the workbench's identities and Registry, `/control/participants`
 * to register itself. TLS certificates are not checked for a localhost target unless --secure.
 */
import { parseArgs } from "node:util";
import { runJourney } from "./journey.ts";
import type { Target } from "./journey.ts";
import { send } from "./net.ts";

export async function playgroundTarget(origin: string, insecure: boolean): Promise<Target> {
  const info = await send({ method: "GET", url: `${origin}/control/info`, insecure });
  if (info.status !== 200) throw new Error(`${origin}/control/info: HTTP ${info.status}`);
  const body = JSON.parse(info.body) as { registry: { lookup: string }; workbench: { role: string; subscriber_id: string; subscriber_url: string }[] };
  const role = (r: string) => {
    const w = body.workbench.find((x) => x.role === r);
    if (!w) throw new Error(`the playground plays no ${r}`);
    return { subscriberId: w.subscriber_id, uri: w.subscriber_url };
  };
  return {
    registry: body.registry.lookup,
    issuer: role("DEPOSIT_ISSUER"),
    index: role("INDEX"),
    insecure,
    register: async (me) => {
      const r = await send({
        method: "POST",
        url: `${origin}/control/participants`,
        body: JSON.stringify({ role: "INVESTOR_APP", subscriber_id: me.subscriberId, ukId: me.ukId, signing_public_key: me.publicKey, subscriber_url: me.uri }),
        headers: { "content-type": "application/json" },
        insecure,
      });
      if (r.status !== 200) throw new Error(`registering with the playground: HTTP ${r.status}: ${r.body}`);
    },
  };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { target: { type: "string", default: "https://localhost:7443" }, secure: { type: "boolean", default: false } } });
  const origin = values.target!.replace(/\/+$/, "");
  const insecure = !values.secure && /^https:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const results = await runJourney(await playgroundTarget(origin, insecure));
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  — ${r.detail}` : ""}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed against ${origin}.`);
  process.exit(failed === 0 ? 0 : 1);
}
