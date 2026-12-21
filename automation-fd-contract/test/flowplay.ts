/**
 * Plays a generated flow's plan on two engines (the `Pair` of journey.ts): the investor-app
 * engine drafts every INV message and the issuer engine every ISS message, each observed by the
 * other, in the plan's order, with the plan's directives and inputs on both sides. It answers
 * "can the engine run this flow at all", whoever the participant under test is.
 *
 * A `timer` runner step moves the clock three days; other runner steps are no-ops.
 */
import { EngineError, type DraftResult, type Finding, type Inbound } from "../src/index.js";
import type { FlowPlan, PlannedMessage } from "../src/flowgen/index.js";
import { inboundFor, Pair, stored, type Side as EngineSide } from "./journey.js";

/** One finding an engine reported while observing a message the other engine sent. */
export interface PlayFinding {
  actionId: string;
  /** The engine that observed the message and reported it. */
  by: "issuer" | "app";
  rule: string;
  detail: string;
  /** The message was sent to be refused (raw or a request-shaping directive), so a finding is the point. */
  expected: boolean;
}

/** How far the plan got, and every finding raised on the way. */
export interface PlayResult {
  /** False when a message could not be drafted or observed; the play stops there. */
  completed: boolean;
  /** The action id of the message the play stopped at. */
  stoppedAt?: string;
  error?: string;
  findings: PlayFinding[];
}

/** How far a `timer` runner step moves the shared clock: it stands for waiting out a window (quote validity, stall, SLA, video KYC). */
const TIMER_MS = 3 * 24 * 60 * 60 * 1000;
// The same list as flowgen's NEGATIVE_DIRECTIVES (runnable.ts): change both together.
/** Directives that make the receiver's findings the expected outcome. */
const NEGATIVE = ["expectError", "expectRefusal", "staleVersion", "wrongDigest", "mutate", "badSignature", "expiredTtl", "fieldLimit", "undeclaredGroup", "staleSnapshot", "outOfOrder"];

/** An empty scenario becomes undefined, so the engine sees no `scenario` at all rather than `{}`. */
const scen = (s: Record<string, unknown>): Record<string, unknown> | undefined => (Object.keys(s).length ? s : undefined);

/**
 * Plays every message of `plan` between the two engines of `pair` (a fresh pair when omitted),
 * in order, and collects what each receiver reports. It stops at the first message an engine
 * cannot draft or observe; findings never stop it, they are returned marked expected or not.
 */
export async function playPlan(plan: FlowPlan, pair?: Pair): Promise<PlayResult> {
  const p = pair ?? (await Pair.create());
  const findings: PlayFinding[] = [];
  // Async requests still waiting for their callback, by action id: what the callback answers, and
  // whether the request was itself sent to be refused.
  const pending = new Map<string, { inbound: Inbound; messageId: string; negative: boolean }>();
  // The sender of a message is `me`, its receiver `other`: INV messages come from the app engine.
  const engineOf = (side: PlannedMessage["side"]): { me: EngineSide; other: EngineSide; meName: "issuer" | "app"; otherName: "issuer" | "app" } =>
    side === "INV" ? { me: p.app, other: p.issuer, meName: "app", otherName: "issuer" } : { me: p.issuer, other: p.app, meName: "issuer", otherName: "app" };
  const note = (actionId: string, by: "issuer" | "app", fs: Finding[], expected: boolean): void => {
    for (const f of fs) findings.push({ actionId, by, rule: f.rule, detail: String((f as { detail?: unknown }).detail ?? ""), expected });
  };

  for (const m of plan.messages) {
    for (const b of m.before) if (b.runner === "timer") p.clock.advance(TIMER_MS);
    const { me, other, meName, otherName } = engineOf(m.side);
    // A raw message, or one carrying a negative directive, is sent to be refused: its findings are expected.
    const negative = m.raw || NEGATIVE.some((k) => k in m.scenario);
    try {
      // A callback answers an async request played earlier: draft it against that request's inbound.
      if (m.kind === "callback") {
        const req = m.responseFor ? pending.get(m.responseFor) : undefined;
        if (!req) return { completed: false, stoppedAt: m.actionId, error: `no pending request for ${m.responseFor}`, findings };
        pending.delete(m.responseFor as string);
        const d: Parameters<typeof me.engine.draft>[1] = { action: m.api, answering: req.inbound };
        const s = scen(m.scenario);
        if (s) d.scenario = s;
        if (Object.keys(m.inputs).length) d.userInputs = m.inputs;
        let answer: DraftResult;
        try {
          answer = await me.engine.draft(me.state, d);
        } catch (e) {
          // A refused request has no callback to draft: the refusal was the answer.
          if (e instanceof EngineError && /no on_\w+ can be drafted/.test(e.message) && req.negative) continue;
          throw e;
        }
        // `stored` round-trips the state through serialisation, as the playground does between calls.
        me.state = stored(me.engine.sent(answer.state, { action: m.api, body: answer.body, pathParams: answer.pathParams, answering: req.messageId }));
        p.clock.advance(1_000);
        const back: Inbound = { body: answer.body, action: m.api };
        const seen = await other.engine.observe(other.state, back);
        other.state = stored(seen.state);
        // A callback to a refused request carries the refusal, so its findings are expected too.
        note(m.actionId, otherName, seen.findings, req.negative || negative);
        continue;
      }

      // A request or webhook: draft it, record it as sent, and let the other engine observe it.
      const d: Parameters<typeof me.engine.draft>[1] = { action: m.api };
      const s = scen(m.scenario);
      if (s) d.scenario = s;
      if (Object.keys(m.inputs).length) d.userInputs = m.inputs;
      const draft = await me.engine.draft(me.state, d);
      me.state = stored(me.engine.sent(draft.state, { action: m.api, body: draft.body, pathParams: draft.pathParams }));
      // A second between messages keeps their timestamps apart and in order.
      p.clock.advance(1_000);
      // A webhook is observed as a bare body; a request goes through its route's method and path params.
      const inbound = m.kind === "webhook" ? ({ body: draft.body, action: m.api } as Inbound) : inboundFor(m.api, draft);
      // As the playground does: the issuer judges an app's request with the scenario of the step that
      // answers it (the SYNC request's own answer scenario, or its callback's).
      const answering = m.kind !== "request" || m.side !== "INV" ? undefined : m.mode === "SYNC" ? m.answerScenario : plan.messages.find((x) => x.responseFor === m.actionId)?.scenario;
      const judgeWith = answering ? scen(answering) : undefined;
      const seen = await other.engine.observe(other.state, judgeWith ? { ...inbound, scenario: judgeWith } : inbound);
      other.state = stored(seen.state);
      note(m.actionId, otherName, seen.findings, negative);
      // A repeated message id is a replay: the receiver judged it once already, so it gets no new answer.
      if (seen.replayOf !== undefined) continue;

      // A SYNC request is answered in the same HTTP exchange: the receiver drafts the answer now and the
      // sender judges it. An async request waits in `pending` for its callback step.
      if (m.kind === "request" && m.mode === "SYNC") {
        const a: Parameters<typeof other.engine.draft>[1] = { action: m.api, answering: inbound };
        const as = scen(m.answerScenario);
        if (as) a.scenario = as;
        if (Object.keys(m.answerInputs).length) a.userInputs = m.answerInputs;
        const answer = await other.engine.draft(other.state, a);
        const sent: Parameters<typeof other.engine.sent>[1] = { action: m.api, body: answer.body, pathParams: answer.pathParams, answering: draft.messageId as string };
        if (answer.httpStatus !== undefined) sent.httpStatus = answer.httpStatus;
        other.state = stored(other.engine.sent(answer.state, sent));
        p.clock.advance(1_000);
        const back: Inbound = { body: answer.body, action: m.api };
        if (answer.httpStatus !== undefined) back.httpStatus = answer.httpStatus;
        const judged = await me.engine.observe(me.state, back);
        me.state = stored(judged.state);
        // An answer drafted to carry an error (expectError) is meant to be flagged by the sender.
        note(m.actionId, meName, judged.findings, negative || "expectError" in m.answerScenario);
      } else if (m.kind === "request") {
        pending.set(m.actionId, { inbound, messageId: draft.messageId as string, negative });
      }
    } catch (e) {
      return { completed: false, stoppedAt: m.actionId, error: (e as Error).message, findings };
    }
  }
  return { completed: true, findings };
}
