/**
 * A two-sided harness: one engine plays the workbench, another plays the participant under test,
 * and every message one drafts the other observes. Each message is also validated against the
 * spec's schemas, and the state is stored and read back (as the playground stores it in Redis)
 * between every call.
 */
import { expect } from "vitest";
import {
  createEngine,
  deserialiseFdState,
  EngineError,
  isAcknowledgement,
  serialiseFdState,
  sodiumReady,
  type DraftResult,
  type EngineConfig,
  type FdEngine,
  type FdScenario,
  type FdState,
  type Finding,
  type Inbound,
  type Json,
} from "../src/index.js";
import { ROUTES, SPEC, SPEC_TEXT, TABLE } from "./helpers.js";
import { schemaErrors } from "./schema.js";

export const BANK = { subscriberId: "fd.examplebank.in", subscriberUri: "https://fd.examplebank.in/fd/v0.1" };
export const APP = { subscriberId: "fd.exampledistributor.in", subscriberUri: "https://fd.exampledistributor.in/fd/v0.1/callbacks" };
export const INDEX = { subscriberId: "index.fd.ondc.org", subscriberUri: "https://index.fd.ondc.org/fd/v0.1" };
export const START = "2026-09-17T04:48:00.000Z"; // 10:18 IST, as the worked journey

export class Clock {
  private t: number;
  constructor(start = START) {
    this.t = Date.parse(start);
  }
  now = (): Date => new Date(this.t);
  advance(ms: number): void {
    this.t += ms;
  }
}

/** Deterministic UUIDs (v4 layout), shared by both engines so message ids never collide. */
export function uuids(): () => string {
  let n = 0;
  return () => {
    n++;
    return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
  };
}

export interface Keys {
  seed: string;
  publicKey: string;
}

export async function keypair(): Promise<Keys> {
  const s = await sodiumReady();
  const pair = s.crypto_sign_keypair();
  return { seed: Buffer.from(pair.privateKey.slice(0, 32)).toString("base64"), publicKey: Buffer.from(pair.publicKey).toString("base64") };
}

/** Round-trips a state through its stored form, as the playground does between calls. */
export function stored(state: FdState): FdState {
  return deserialiseFdState(serialiseFdState(state));
}

export interface Side {
  engine: FdEngine;
  state: FdState;
}

export interface Exchange {
  request: DraftResult;
  answer?: DraftResult;
  workbenchFindings: Finding[];
  participantFindings: Finding[];
}

/** A drafted message as the receiving engine observes it (exported for tests that observe by hand). */
export function inboundFor(action: string, draft: DraftResult): Inbound {
  const route = ROUTES.get(action);
  const inbound: Inbound = { body: draft.body, action, method: route.method, pathParams: draft.pathParams };
  if (draft.httpStatus !== undefined) inbound.httpStatus = draft.httpStatus;
  return inbound;
}

/** The schema a body must meet: a request, callback or webhook body, or a SYNC answer (a result or a NACK). */
export function expectSchemaValid(action: string, body: Json, leg: "request" | "response"): void {
  const route = ROUTES.get(action);
  if (leg === "request" && route.method === "GET") return; // the internal frame, not a wire body
  expect(schemaErrors(action, leg, body), `${action} ${leg}`).toEqual([]);
}

export interface PairOptions {
  clock?: Clock;
  issuerFixtures?: EngineConfig["fixtures"];
  /** Fixtures for the investor-app engine, as issuerFixtures are for the issuer's. */
  appFixtures?: EngineConfig["fixtures"];
  appKeyLookup?: EngineConfig["keyLookup"];
}

/**
 * The issuer engine and the investor-app engine of one transaction. `issuer` and `app` hold
 * each side's engine and current state.
 */
export class Pair {
  readonly clock: Clock;
  readonly keys: Keys;
  readonly issuer: Side;
  readonly app: Side;

  private constructor(clock: Clock, keys: Keys, issuer: Side, app: Side) {
    this.clock = clock;
    this.keys = keys;
    this.issuer = issuer;
    this.app = app;
  }

  static async create(opts: PairOptions = {}): Promise<Pair> {
    const clock = opts.clock ?? new Clock();
    const keys = await keypair();
    const uuid = uuids();
    const issuerConfig: EngineConfig = {
      spec: SPEC,
      routes: TABLE,
      identity: { ...BANK, signingPrivateKey: keys.seed, uniqueKeyId: "k-2026-09" },
      role: "DEPOSIT_ISSUER",
      clock: clock.now,
      uuid,
    };
    if (opts.issuerFixtures) issuerConfig.fixtures = opts.issuerFixtures;
    const issuer = createEngine(issuerConfig);
    const app = createEngine({
      spec: SPEC_TEXT,
      routes: { "x-fd-routes": TABLE },
      identity: APP,
      role: "INVESTOR_APP",
      clock: clock.now,
      uuid,
      counterparty: BANK,
      ...(opts.appFixtures ? { fixtures: opts.appFixtures } : {}),
      keyLookup:
        opts.appKeyLookup ??
        (async (subscriberId, uniqueKeyId) => {
          if (subscriberId !== BANK.subscriberId || uniqueKeyId !== "k-2026-09") throw new Error(`no key ${subscriberId}|${uniqueKeyId}`);
          return keys.publicKey;
        }),
    });
    return new Pair(clock, keys, { engine: issuer, state: issuer.initialState() }, { engine: app, state: app.initialState("6a0b6b2e-64c4-4c8a-9b2a-3f6f1c2d55aa") });
  }

  /** The app drafts and sends `action`; the issuer observes it and answers (SYNC answer or callback); the app observes the answer. */
  async request(action: string, opts: { scenario?: FdScenario; userInputs?: Record<string, unknown>; answerScenario?: FdScenario; answerInputs?: Record<string, unknown> } = {}): Promise<Exchange> {
    const route = ROUTES.get(action);
    const req: Parameters<FdEngine["draft"]>[1] = { action };
    if (opts.scenario) req.scenario = opts.scenario;
    if (opts.userInputs) req.userInputs = opts.userInputs;
    const request = await this.app.engine.draft(this.app.state, req);
    expectSchemaValid(action, request.body, "request");
    this.app.state = stored(this.app.engine.sent(request.state, { action, body: request.body, pathParams: request.pathParams }));
    this.clock.advance(1_000);

    const inbound = inboundFor(action, request);
    const seen = await this.issuer.engine.observe(this.issuer.state, inbound);
    this.issuer.state = stored(seen.state);
    const exchange: Exchange = { request, workbenchFindings: seen.findings, participantFindings: [] };
    if (seen.replayOf !== undefined) return exchange;

    const answerAction = route.mode === "SYNC" ? action : (route.callback as string);
    const answerReq: Parameters<FdEngine["draft"]>[1] = { action: answerAction, answering: inbound };
    if (opts.answerScenario) answerReq.scenario = opts.answerScenario;
    if (opts.answerInputs) answerReq.userInputs = opts.answerInputs;
    let answer: DraftResult;
    try {
      answer = await this.issuer.engine.draft(this.issuer.state, answerReq);
    } catch (e) {
      // No callback can carry an unknown or foreign application: the test inspects the findings.
      if (e instanceof EngineError && /no on_\w+ can be drafted/.test(e.message)) return exchange;
      throw e;
    }
    exchange.answer = answer;
    const leg = route.mode === "SYNC" ? "response" : "request";
    if (!(leg === "response" && isAcknowledgement(answer.body))) expectSchemaValid(answerAction, answer.body, leg);
    const sent: Parameters<FdEngine["sent"]>[1] = { action: answerAction, body: answer.body, pathParams: answer.pathParams, answering: request.messageId as string };
    if (answer.httpStatus !== undefined) sent.httpStatus = answer.httpStatus;
    this.issuer.state = stored(this.issuer.engine.sent(answer.state, sent));
    this.clock.advance(1_000);

    const back: Inbound = { body: answer.body, action: answerAction };
    if (answer.httpStatus !== undefined) back.httpStatus = answer.httpStatus;
    const judged = await this.app.engine.observe(this.app.state, back);
    this.app.state = stored(judged.state);
    exchange.participantFindings = judged.findings;
    return exchange;
  }

  /** The issuer drafts and sends an unsolicited webhook; the app observes it. */
  async webhook(action: string, userInputs: Record<string, unknown> = {}, scenario?: FdScenario): Promise<{ draft: DraftResult; findings: Finding[] }> {
    const req: Parameters<FdEngine["draft"]>[1] = { action, userInputs };
    if (scenario) req.scenario = scenario;
    const draft = await this.issuer.engine.draft(this.issuer.state, req);
    expectSchemaValid(action, draft.body, "request");
    this.issuer.state = stored(this.issuer.engine.sent(draft.state, { action, body: draft.body, pathParams: draft.pathParams }));
    this.clock.advance(1_000);
    const judged = await this.app.engine.observe(this.app.state, { body: draft.body, action });
    this.app.state = stored(judged.state);
    return { draft, findings: judged.findings };
  }

  /** Runs the booking journey up to (and including) `until`, expecting no finding on either side. */
  async bookUntil(until: string): Promise<void> {
    for (const step of BOOKING_JOURNEY) {
      const findings = step.webhook ? (await this.webhook(step.action, step.userInputs ?? {})).findings : await this.both(step.action);
      expect(findings, step.action).toEqual([]);
      if (step.action === until) return;
    }
  }

  private async both(action: string): Promise<Finding[]> {
    const x = await this.request(action);
    return [...x.workbenchFindings, ...x.participantFindings];
  }
}

/** The booking journey of `deposit-journey.md`, NTB, VKYC not exercised. */
export const BOOKING_JOURNEY: { action: string; webhook?: boolean; userInputs?: Record<string, unknown> }[] = [
  { action: "quote_request" },
  { action: "consent_grant" },
  { action: "application_create" },
  { action: "eligibility_check" },
  { action: "party_submit" },
  { action: "kyc_initiate" },
  { action: "on_kyc_status", webhook: true },
  { action: "account_link" },
  { action: "nominee_register" },
  { action: "application_read" },
  { action: "application_confirm" },
  { action: "payment_instruct" },
  { action: "on_payment_status", webhook: true, userInputs: { paymentState: "REALISED" } },
  { action: "payment_report" },
  { action: "on_deposit_booked", webhook: true },
  { action: "deposit_read" },
];
