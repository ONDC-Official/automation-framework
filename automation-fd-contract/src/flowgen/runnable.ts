/**
 * Which generated flows the workbench can run today. A rule names in `needs` the engine,
 * directive or transport features its flows wait on; a flow is runnable when every one of them is
 * in ENGINE_FEATURES. A flow that is not runnable is still generated and listed, with what it
 * waits on, so a participant sees its whole test plan.
 *
 * Features are added here as they land (phase 4: transport directives; phase 5: engine gaps).
 */
import type { GeneratedFlow } from "./build.js";
import type { FlowgenRole } from "./types.js";

/** The features the workbench has today: a flow needing only these is runnable. */
export const ENGINE_FEATURES: ReadonlySet<string> = new Set<string>([
  // Phase 3: a message the mock sends to be refused carries scenario.expectRefusal (and the inputs
  // or mutation that make it wrong); the engine judges the participant's refusal against it.
  "directive.refusal",
  // Phase 4: fd-transport breaks the signature, or stamps the message past its ttl (X-Pwb-Fd-Scenario);
  // the engine expects a PROTOCOL class refusal unless the step names another.
  "transport.badSignature",
  "transport.expiredTtl",
  // Phase 5: the spec's normative interest computation (Compounding) on both sides; eligibility
  // BLOCKED and its rejection; KYC REJECTED/FAILED; video KYC before and after funding.
  "engine.arithmetic",
  "engine.eligibilityBlocked",
  "engine.kycOutcomes",
  "engine.vkycAfterFunding",
  "engine.vkycBeforeFunding",
  // Phase 5: a request with no consent (refused CONSENT_ABSENT_OR_EXPIRED); a value outside a
  // declared field constraint (the mock issuer enforces its own).
  "directive.noConsent",
  "directive.fieldLimit",
  // Phase 5: cancelling a BOOKED deposit before its value date (sameDayCancellationAfterBooking);
  // application_resume with the application's resumeToken.
  "engine.cancelAfterBooking",
  "engine.resume",
  // Phase 5: after booking (engine/servicing.ts): servicing requests with withdrawal previews by
  // the normative computation, documents, grievances (and their SLA escalation), lifecycle events;
  // a request in an undeclared action group refused FD-PARTICIPANT-0003.
  "engine.servicing",
  "engine.lifecycle",
  "engine.documents",
  "engine.grievance",
  "directive.undeclaredGroup",
]);

/** Every feature a rule may name, with what it is. */
export const KNOWN_FEATURES: Readonly<Record<string, string>> = {
  "discovery.issuerAnswers": "discovery requests reach the issuer, or a mock index the playground routes to (the spec names INDEX as callee; the playground has no index route yet)",
  "transport.badSignature": "the transport sends a request with a signature that does not verify",
  "transport.expiredTtl": "the transport sends a request past its context.ttl",
  "directive.fieldLimit": "the engine drafts a field outside a declared fieldConstraint",
  "directive.undeclaredGroup": "the engine drafts a request in an action group the participant did not declare",
  "engine.sla": "the engine times declared SLA commitments against real elapsed windows (the flow is timers only; the test clock does not move in the playground)",
  "engine.documents": "the engine drafts and judges document actions",
  "engine.grievance": "the engine drafts and judges grievance actions",
  "engine.lifecycle": "the engine drafts and judges on_lifecycle_event",
  "engine.kycOutcomes": "the engine drafts every KYC outcome",
  "engine.arithmetic": "the engine checks interest and payout arithmetic",
  "engine.offer": "the engine prices a specialOffer window (the spec gives SpecialOffer a validity window but no rate of its own, so there is nothing to price against)",
  "engine.servicing": "the engine drafts and judges servicing requests",
  "engine.eligibilityBlocked": "the engine drafts eligibility blocked outcomes",
  "engine.vkycAfterFunding": "the engine runs video KYC after funding with its window",
  "engine.vkycBeforeFunding": "the engine runs video KYC before funding (today only after funding)",
  "directive.refusal": "the mock drafts a message meant to be refused (over a limit, a reserved value, …) and expects the refusal",
  "engine.cancelAfterBooking": "the engine cancels a BOOKED deposit before its value date (today BOOKED is terminal)",
  "engine.resume": "the engine drafts application_resume",
  "directive.noConsent": "the engine drafts a consent-gated request with no consent granted",
};

/**
 * Needs that follow from a flow's steps and parameters rather than from its rule. With the role
 * under test: a message sent to be refused (`raw`) that the mock sends needs a refusal expectation
 * (`expectRefusal`, or a directive that implies one); without it a participant that accepts the
 * wrong message would pass.
 */
export function derivedNeeds(flow: GeneratedFlow, role?: FlowgenRole): string[] {
  const out: string[] = [];
  // Video KYC before funding is a property of the scheme, not of the rule that picked the flow.
  if (flow.params.vk === "BEFORE_FUNDING" && flow.blocks.includes("VKYC")) out.push("engine.vkycBeforeFunding");
  const npSide = role === "INVESTOR_APP" ? "INV" : role === "DEPOSIT_ISSUER" ? "ISS" : undefined;
  // Inputs alone do not make a refusal test: the mock must also know to expect the refusal, or a
  // participant that accepts the wrong message passes. Transport and group directives carry needs of their own.
  const judged = (sc: Record<string, unknown> | undefined): boolean => !!sc && ["expectRefusal", "expectError", "badSignature", "expiredTtl", "undeclaredGroup", "fieldLimit"].some((k) => k in sc);
  if (npSide && flow.steps.some((s) => s.kind === "message" && s.raw && s.side !== npSide && !judged(s.scenario))) out.push("directive.refusal");
  return out;
}

export interface Runnability {
  /** Every need is in the feature set. */
  runnable: boolean;
  /** Features the flow needs that the workbench does not have yet. */
  waitsOn: string[];
}

/** Whether the workbench can run a flow with `features`; its needs are the rule's plus derivedNeeds. */
export function runnability(flow: GeneratedFlow, features: ReadonlySet<string> = ENGINE_FEATURES, role?: FlowgenRole): Runnability {
  const waitsOn = [...new Set([...flow.needs, ...derivedNeeds(flow, role)])].filter((n) => !features.has(n));
  return { runnable: waitsOn.length === 0, waitsOn };
}

/** Directives that make a message a deliberate deviation the receiver must catch. */
export const NEGATIVE_DIRECTIVES = ["expectError", "expectRefusal", "staleVersion", "wrongDigest", "mutate", "badSignature", "expiredTtl", "fieldLimit", "undeclaredGroup", "staleSnapshot", "outOfOrder"] as const;

/**
 * A flow the workbench can play against itself (the playground's testing mode: one session per
 * side, the mock on each): no message is sent wrong on purpose, since the other mock would not
 * be at fault for catching it, nor at fault for missing it.
 */
export function selfPlayable(flow: GeneratedFlow): boolean {
  return !flow.steps.some((s) => s.kind === "message" && (s.raw || NEGATIVE_DIRECTIVES.some((k) => s.scenario !== undefined && k in s.scenario)));
}
