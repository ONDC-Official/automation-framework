/**
 * FD sessions (HLD: POST /control/sessions, GET /control/sessions/:id): what the website's
 * backend opens when a tester starts a Scenario Testing session for the FD domain. A session
 * names one participant, which it registers (with its capability declaration), and is the unit
 * the FD pages show: the participant, its plan, its runs, its certificates and go-live, and its
 * exchanges with personal data masked. Sessions are kept as files and survive a restart.
 *
 * The website's backend calls these with the control token, server to server; the browser never
 * sees the token. Who may open which session is the backend's to check (it owns the login).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Evidence, JsonObject } from "@ondc-fd/fd-transport";
import type { Certification } from "@ondc-fd/fd-certification";
import { maskExchange } from "@ondc-fd/fd-judge";
import type { Participant } from "../state/state-dir.ts";

export interface FdSession {
  sessionId: string;
  participant: string;
  role: "INVESTOR_APP" | "DEPOSIT_ISSUER";
  userId?: string;
  createdAt: string;
  /** The evidence seq when the session opened: its exchanges are the ones after it. */
  fromSeq: number;
}

/** Session ids come from the website's session store: letters, digits, '-' and '_'. */
const SESSION_ID = /^[A-Za-z0-9_-]{8,128}$/;

export class SessionStore {
  private readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }
  put(s: FdSession): void {
    const tmp = join(this.dir, `.${s.sessionId}.tmp`);
    writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n");
    renameSync(tmp, join(this.dir, `${s.sessionId}.json`));
  }
  get(id: string): FdSession | undefined {
    if (!SESSION_ID.test(id)) return undefined;
    const f = join(this.dir, `${id}.json`);
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as FdSession) : undefined;
  }
  list(): FdSession[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".json") && !f.startsWith("."))
      .map((f) => JSON.parse(readFileSync(join(this.dir, f), "utf8")) as FdSession);
  }
}

export interface SessionContext {
  store: SessionStore;
  certification: Certification;
  evidence: Evidence;
  participants: () => Participant[];
  register: (b: JsonObject) => { status: number; body: JsonObject };
  /** The workbench's own identities: the session page shows the one the participant exchanges with. */
  workbench: { role: string; subscriber_id: string; subscriber_url: string }[];
}

type Reply = (status: number, body: unknown) => void;

/** Handles /control/sessions…; false when the path is not one. */
export async function sessionRoute(ctx: SessionContext, method: string, sub: string, url: URL, body: () => Promise<JsonObject>, reply: Reply): Promise<boolean> {
  if (method === "POST" && sub === "/sessions") {
    const b = await body();
    const sessionId = String(b["sessionId"] ?? "");
    if (!SESSION_ID.test(sessionId)) return reply(400, { error: "sessionId must be 8–128 letters, digits, '-' or '_'" }), true;
    const existing = ctx.store.get(sessionId);
    if (existing && existing.participant !== b["subscriber_id"]) return reply(409, { error: `session ${sessionId} is already for ${existing.participant}` }), true;
    // A session registers the participant; it must not quietly change one already registered.
    const known = ctx.participants().find((x) => x.subscriber_id === b["subscriber_id"]);
    if (known && known.role !== b["role"]) {
      return reply(409, { error: `${known.subscriber_id} is registered as ${known.role === "DEPOSIT_ISSUER" ? "a deposit issuer (BPP)" : "an investor app (BAP)"}; pick that role, or register another subscriber id` }), true;
    }
    // No declaration given: keep the one it has (dropping it would lapse its certificates).
    if (known?.declaration && b["declaration"] === undefined) b["declaration"] = known.declaration as unknown as JsonObject;
    const r = ctx.register(b);
    if (r.status !== 200) return reply(r.status, r.body), true;
    const s: FdSession = existing ?? {
      sessionId,
      participant: String(b["subscriber_id"]),
      role: b["role"] as FdSession["role"],
      ...(typeof b["userId"] === "string" && b["userId"] ? { userId: b["userId"] } : {}),
      createdAt: new Date().toISOString(),
      fromSeq: ctx.evidence.since(0).at(-1)?.seq ?? 0,
    };
    ctx.store.put(s);
    return reply(200, { session: s, ...(r.body["warning"] ? { warning: r.body["warning"] } : {}) }), true;
  }
  const m = /^\/sessions\/([A-Za-z0-9_-]+)(\/exchanges)?$/.exec(sub);
  if (!m || method !== "GET") return false;
  const s = ctx.store.get(m[1]!);
  if (!s) return reply(404, { error: `no FD session ${m[1]}` }), true;
  if (m[2]) {
    // The participant's exchanges in this session, masked: this leaves the machine.
    const since = Math.max(Number(url.searchParams.get("since") ?? 0), s.fromSeq);
    return reply(200, ctx.evidence.since(since).filter((e) => e.counterparty === s.participant).map(maskExchange)), true;
  }
  return reply(200, view(ctx, s)), true;
}

/** Everything the FD session page shows. */
function view(ctx: SessionContext, s: FdSession): JsonObject {
  const p = ctx.participants().find((x) => x.subscriber_id === s.participant);
  let plan: unknown;
  let planError: string | undefined;
  try {
    plan = ctx.certification.plan(s.participant);
  } catch (e) {
    planError = (e as Error).message;
  }
  const runs = ctx.certification.runs.list(s.participant).filter((r) => r.sessionId === s.sessionId);
  const certificates = ctx.certification.certificates.list(s.participant).map((c) => ({ certificateId: c.certificate.certificateId, verdict: c.certificate.verdict, issuedAt: c.certificate.issuedAt, runs: c.certificate.runs.map((r) => r.runId) }));
  return {
    session: s as unknown as JsonObject,
    participant: p ? { subscriber_id: p.subscriber_id, role: p.role, subscriber_url: p.subscriber_url ?? "", ukId: p.ukId, actionGroups: p.actionGroups ?? [], hasDeclaration: !!p.declaration, declarationVersion: p.declaration?.declarationVersion ?? null } : null,
    ...(plan ? { plan: plan as JsonObject } : {}),
    ...(planError ? { planError } : {}),
    runs: runs as unknown as JsonObject[],
    certificates,
    goLive: ctx.certification.goLive(s.participant) as unknown as JsonObject,
    // An issuer is tested by the workbench's investor app; an investor app sends its requests to the workbench's issuer.
    counterpart: (ctx.workbench.find((w) => w.role === (s.role === "DEPOSIT_ISSUER" ? "INVESTOR_APP" : "DEPOSIT_ISSUER")) ?? null) as JsonObject | null,
  };
}
