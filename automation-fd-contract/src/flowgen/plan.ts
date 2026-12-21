/**
 * A generated flow as an ordered list of messages, whoever is under test: each async request is
 * followed by its callback (right after it, or where a block lists that callback explicitly, as
 * when it is delivered late), with `<api>_<n>` ids and `responseFor` links.
 *
 * Directives are kept as written on the request (`scenario`) and, for the answer, split out onto
 * the callback (`answerScenario`, `answerInputs`): `compile-pwb.ts` keeps whichever half the mock
 * drafts, and a two-engine test can play both.
 */
import type { RouteMode } from "../routes.js";
import type { GeneratedFlow, GeneratedMessageStep } from "./build.js";
import type { SpecIndex } from "./spec-index.js";
import type { Side } from "./types.js";

/** Directives the drafter of an answer applies; the others shape the request itself. */
export const ANSWER_DIRECTIVES: ReadonlySet<string> = new Set(["expectError", "mutate", "staleSnapshot", "withhold", "outOfOrder", "deliveries", "expectRequest"]);

/** One message of a flow, in send order, with what the drafting engine needs. */
export interface PlannedMessage {
  /** The spec action. */
  api: string;
  /** `<api>_<n>`, unique in the flow: the playground step's action_id. */
  actionId: string;
  /** The sender. */
  side: Side;
  mode: RouteMode;
  kind: "request" | "callback" | "webhook";
  /** For a callback, the action id of the request it answers. */
  responseFor: string | null;
  /** For an async request, the action id of its callback step. */
  answeredBy: string | null;
  /** For the tester: what must come back, the step label, and a note when sent wrong on purpose. */
  description: string;
  raw: boolean;
  /** Engine userInputs and directives for drafting this message. */
  inputs: Record<string, unknown>;
  scenario: Record<string, unknown>;
  /**
   * For a SYNC request: the directives and inputs for drafting its answer. A callback step carries
   * its own answer directives in `scenario` and `inputs`.
   */
  answerScenario: Record<string, unknown>;
  answerInputs: Record<string, unknown>;
  /** Runner steps (pages, timers, checks) that come before this message. */
  before: { runner: string; text: string; expect?: string }[];
}

/** A flow as messages; runner steps ride on the message after them, or in `after`. */
export interface FlowPlan {
  messages: PlannedMessage[];
  /** Runner steps after the last message. */
  after: { runner: string; text: string; expect?: string }[];
}

// A step's directives, split into those for its answer and those for the request itself.
const split = (s: Record<string, unknown> | undefined): { answer: Record<string, unknown>; request: Record<string, unknown> } => {
  const answer: Record<string, unknown> = {};
  const request: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s ?? {})) (ANSWER_DIRECTIVES.has(k) ? answer : request)[k] = v;
  return { answer, request };
};

/** Orders a generated flow's messages, adding the callback each async request implies. */
export function planFlow(flow: GeneratedFlow, spec: SpecIndex): FlowPlan {
  const messages: PlannedMessage[] = [];
  const counts = new Map<string, number>();
  const nextId = (api: string): string => {
    const n = (counts.get(api) ?? 0) + 1;
    counts.set(api, n);
    return `${api}_${n}`;
  };
  let before: PlannedMessage["before"] = [];
  /** Async requests whose callback a later step lists explicitly: callback action → request message. */
  const awaiting = new Map<string, PlannedMessage>();
  const steps = flow.steps;

  // Whether a later step lists `callback` itself before `request` is sent again; if so, that step
  // is where the callback goes rather than right after the request.
  const explicitCallbackLater = (from: number, callback: string, request: string): boolean => {
    for (let j = from + 1; j < steps.length; j++) {
      const s = steps[j];
      if (!s || s.kind !== "message") continue;
      if (s.action === callback) return true;
      if (s.action === request) return false;
    }
    return false;
  };

  // The callback answering `req`: it inherits the request's answer directives and inputs, plus any
  // answer directives the explicit callback step `m` (when there is one) adds.
  const callbackFor = (req: PlannedMessage, m: GeneratedMessageStep | undefined, cb: string): PlannedMessage => {
    const { answer } = split(m?.scenario);
    const id = nextId(cb);
    req.answeredBy = id;
    return {
      api: cb,
      actionId: id,
      side: spec.sideOf(cb),
      mode: "ASYNC_ACK_CALLBACK",
      kind: "callback",
      responseFor: req.actionId,
      answeredBy: null,
      description: m ? m.expect : `answer to ${req.api}`,
      raw: false,
      inputs: { ...req.answerInputs },
      scenario: { ...req.answerScenario, ...answer },
      answerScenario: {},
      answerInputs: {},
      before: [],
    };
  };

  steps.forEach((st, i) => {
    // Runner steps collect until the next message, which carries them.
    if (st.kind === "runner") {
      before.push(st.expect === undefined ? { runner: st.runner, text: st.text } : { runner: st.runner, text: st.text, expect: st.expect });
      return;
    }
    const route = spec.find(st.action)?.route;
    // A callback a block lists for a request already sent: answer that request here.
    if (route?.kind === "callback") {
      const req = awaiting.get(st.action);
      if (req) {
        awaiting.delete(st.action);
        const cb = callbackFor(req, st, st.action);
        cb.before = before;
        before = [];
        messages.push(cb);
        return;
      }
    }
    const { answer, request } = split(st.scenario);
    const description = [st.expect, st.label ? `(${st.label})` : "", st.raw ? "[sent on purpose in a form that must be refused]" : ""].filter(Boolean).join(" ");
    const msg: PlannedMessage = {
      api: st.action,
      actionId: nextId(st.action),
      side: st.side,
      mode: st.mode,
      kind: route?.kind === "webhook" || st.mode === "WEBHOOK" ? "webhook" : route?.kind === "callback" ? "callback" : "request",
      responseFor: null,
      answeredBy: null,
      description,
      raw: st.raw === true,
      inputs: { ...(st.inputs ?? {}) },
      // The request keeps every directive: an investor-app engine reads expectError on its own request.
      scenario: { ...request, ...answer },
      // A webhook has no answer to draft beyond its Ack.
      answerScenario: st.mode === "WEBHOOK" ? {} : answer,
      answerInputs: st.mode === "WEBHOOK" ? {} : { ...(st.inputs ?? {}) },
      before,
    };
    before = [];
    messages.push(msg);
    // A replay (`retry`) is answered by replaying the original Ack; no second callback.
    if (st.mode === "ASYNC_ACK_CALLBACK" && st.callback && st.scenario?.retry === undefined) {
      if (explicitCallbackLater(i, st.callback, st.action)) awaiting.set(st.callback, msg);
      else messages.push(callbackFor(msg, undefined, st.callback));
    }
  });
  // A callback a block promised later but never listed: answer at the end.
  for (const [cb, req] of awaiting) messages.push(callbackFor(req, undefined, cb));
  return { messages, after: before };
}
