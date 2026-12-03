/**
 * A pretend participant, for trying the workbench the way a tester would without an FD app of
 * your own: a second workbench with its own subscriber ids and keys, which trusts the
 * workbench's Registry. It offers both roles:
 *
 *   - its issuer (`issuer.sample-np.local`), which the workbench tests as investor app;
 *   - its investor app (`investor-app.sample-np.local`), which receives the workbench issuer's
 *     webhooks and, on `drive`, sends its own requests to the workbench issuer.
 *
 * It does not register itself with the workbench: that is the tester's step (the website's New
 * session form, or POST /control/sessions). It prints, and writes to <state>/registration.json,
 * exactly what to enter for each role.
 */
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { request } from "@ondc-fd/fd-transport";
import type { JsonObject } from "@ondc-fd/fd-transport";
import type { Workbench } from "@ondc-fd/workbench";
import { startWorkbench } from "@ondc-fd/workbench";
import { labExtension } from "@ondc-fd/lab";

export const SAMPLE_IDS = { DEPOSIT_ISSUER: "issuer.sample-np.local", INDEX: "index.sample-np.local", INVESTOR_APP: "investor-app.sample-np.local" } as const;
const GROUPS = ["BOOKING", "SERVICING", "GRIEVANCE"];
const EFFECTIVE_FROM = "2026-01-01T00:00:00.000+05:30";

/** What a tester enters to register one role of the participant. */
export interface RegistrationCard {
  role: "DEPOSIT_ISSUER" | "INVESTOR_APP";
  subscriber_id: string;
  ukId: string;
  signing_public_key: string;
  subscriber_url: string;
  /** The capability declaration (the spec's Participant object). */
  declaration: JsonObject;
  /** For an issuer: a PAN it holds a relationship for (certification scenario 2 and the sweep). */
  knownPan?: string;
}

export interface Registration {
  origin: string;
  workbench: string;
  /** The workbench issuer this participant's investor app sends its requests to on `drive`. */
  workbenchIssuer: string;
  /** The workbench index, where its investor app sends discovery (the workbench plays every counterparty of an investor app). */
  workbenchIndex?: { subscriberId: string; uri: string };
  cards: RegistrationCard[];
}

type Info = { workbench: { role: string; subscriber_id: string; ukId: string; signing_public_key: string; subscriber_url: string }[] };

async function workbenchInfo(workbench: string): Promise<Info> {
  let r;
  try {
    r = await request({ method: "GET", url: `${workbench}/control/info`, insecureTls: true });
  } catch (e) {
    throw new Error(`cannot reach the workbench at ${workbench} (${(e as Error).message}). Start it first: npm run workbench`);
  }
  if (r.status !== 200) throw new Error(`the workbench at ${workbench} answered /control/info with HTTP ${r.status}`);
  return JSON.parse(r.body) as Info;
}

export function registrationCards(np: Workbench): RegistrationCard[] {
  const i = np.identities.DEPOSIT_ISSUER;
  const a = np.identities.INVESTOR_APP;
  return [
    {
      role: "DEPOSIT_ISSUER",
      subscriber_id: i.subscriberId,
      ukId: i.uniqueKeyId,
      signing_public_key: i.publicKey,
      subscriber_url: i.uri,
      declaration: { ...np.issuer.participant(), actionGroups: GROUPS, declarationEffectiveFrom: EFFECTIVE_FROM },
      ...(np.issuer.workedPan ? { knownPan: np.issuer.workedPan } : {}),
    },
    {
      role: "INVESTOR_APP",
      subscriber_id: a.subscriberId,
      ukId: a.uniqueKeyId,
      signing_public_key: a.publicKey,
      subscriber_url: a.uri,
      declaration: { subscriberId: a.subscriberId, role: "INVESTOR_APP", legalName: "Sample Investments (pretend participant)", distributionBasis: "AMFI-registered distributor", actionGroups: GROUPS, declarationVersion: "1", declarationEffectiveFrom: EFFECTIVE_FROM },
    },
  ];
}

/** Starts the pretend participant next to a running workbench. */
export async function startSampleParticipant(opts: { workbench: string; stateDir: string; port: number; host?: string; callbackDelayMs?: number; realisationDelayMs?: number; vkycWindowMs?: number; workbenchToken?: string }): Promise<{ np: Workbench; registration: Registration }> {
  const workbench = opts.workbench.replace(/\/+$/, "");
  const info = await workbenchInfo(workbench);
  const wbIssuer = info.workbench.find((w) => w.role === "DEPOSIT_ISSUER");
  if (!wbIssuer) throw new Error("the workbench describes no issuer");
  const np = await startWorkbench({
    stateDir: opts.stateDir,
    port: opts.port,
    ...(opts.host ? { host: opts.host } : {}),
    ...(opts.callbackDelayMs !== undefined ? { callbackDelayMs: opts.callbackDelayMs } : {}),
    ...(opts.realisationDelayMs !== undefined ? { realisationDelayMs: opts.realisationDelayMs } : {}),
    ...(opts.vkycWindowMs !== undefined ? { vkycWindowMs: opts.vkycWindowMs } : {}),
    subscriberIds: SAMPLE_IDS,
    upstreamRegistry: `${workbench}/registry/v2.0/lookup`,
    // fd-lab's sweep: how `drive` makes the pretend investor app send its requests.
    extensions: [labExtension()],
  });
  // The pretend investor app sends its requests to the workbench issuer, so it must know it.
  const reg = await request({
    method: "POST",
    url: `${np.origin}/control/participants`,
    insecureTls: true,
    headers: { "content-type": "application/json", "x-fd-control-token": np.controlToken },
    body: JSON.stringify({ role: "DEPOSIT_ISSUER", subscriber_id: wbIssuer.subscriber_id, ukId: wbIssuer.ukId, signing_public_key: wbIssuer.signing_public_key, subscriber_url: wbIssuer.subscriber_url }),
  });
  if (reg.status !== 200) {
    await np.close();
    throw new Error(`could not register the workbench issuer with the pretend participant: ${reg.body}`);
  }
  const wbIndex = info.workbench.find((w) => w.role === "INDEX");
  const registration: Registration = { origin: np.origin, workbench, workbenchIssuer: wbIssuer.subscriber_id, ...(wbIndex ? { workbenchIndex: { subscriberId: wbIndex.subscriber_id, uri: wbIndex.subscriber_url } } : {}), cards: registrationCards(np) };
  // Its Registry entries at the workbench (a real participant's are made at ONDC onboarding), when the workbench's token is at hand.
  if (opts.workbenchToken) {
    for (const c of registration.cards) {
      const r = await request({ method: "POST", url: `${workbench}/control/participants`, insecureTls: true, headers: { "content-type": "application/json", "x-fd-control-token": opts.workbenchToken }, body: JSON.stringify({ role: c.role, subscriber_id: c.subscriber_id, ukId: c.ukId, signing_public_key: c.signing_public_key, subscriber_url: c.subscriber_url, declaration: c.declaration }) });
      if (r.status !== 200) {
        await np.close();
        throw new Error(`the workbench refused the Registry entry for ${c.subscriber_id}: ${r.body}`);
      }
    }
  }
  writeFileSync(join(opts.stateDir, "registration.json"), JSON.stringify(registration, null, 2) + "\n");
  return { np, registration };
}

/**
 * Makes the pretend investor app send its requests (the coverage journey) to the workbench
 * issuer: what an investor app's tester does during a certification run.
 */
export async function drive(stateDir: string): Promise<JsonObject> {
  const file = join(stateDir, "registration.json");
  if (!existsSync(file)) throw new Error(`no ${file}: start the pretend participant first (npm run participant)`);
  const reg = JSON.parse(readFileSync(file, "utf8")) as Registration;
  const token = readFileSync(join(stateDir, "control-token"), "utf8").trim();
  const r = await request({
    method: "POST",
    url: `${reg.origin}/control/sweep`,
    insecureTls: true,
    timeoutMs: 600_000,
    headers: { "content-type": "application/json", "x-fd-control-token": token },
    body: JSON.stringify({ to: reg.workbenchIssuer, groups: GROUPS }),
  });
  const body = JSON.parse(r.body || "{}") as JsonObject;
  if (r.status !== 200) throw new Error(`the pretend participant refused: ${String(body["error"] ?? r.body)}`);
  return body;
}
