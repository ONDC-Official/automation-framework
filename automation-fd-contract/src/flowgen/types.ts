/**
 * flowgen: a participant's capability declaration becomes that session's test flows.
 *
 * Rules read declared fields and pick flow skeletons; skeletons chain blocks; blocks are the
 * steps, each a spec action (or a runner step such as a timer or a page the tester completes).
 * Ported from the standalone flow generator (FD 0.1.2) to FD 0.1.4.
 */

/** The role of the participant under test; the mock plays the other one. */
export type FlowgenRole = "DEPOSIT_ISSUER" | "INVESTOR_APP";

/** Who sends a message step: the investor-app side or the issuer side. */
export type Side = "INV" | "ISS";

/** Placeholder values a rule passes down to skeletons and blocks (`{scheme}`, `{pay}`, …). */
export type Params = Record<string, unknown>;

/** A step that is a spec message. `action` and the strings may hold `{placeholders}`. */
export interface MessageStep {
  action: string;
  /** What must come back, in words; shown to the tester. */
  expect: string;
  /** Extra label after the action name, e.g. "×5, same messageId". */
  label?: string;
  /** The step is sent on purpose in a form the counterparty must refuse; shown as written. */
  raw?: boolean;
  /** Overrides the sender read from the spec's `x-fd-caller` (for either-party webhooks). */
  side?: Side;
  /** Engine `userInputs` for this step; values may hold placeholders. */
  inputs?: Record<string, unknown>;
  /** Engine scenario directives for this step (`expectError`, `wrongDigest`, `retry`, …). */
  scenario?: Record<string, unknown>;
}

/**
 * What a runner step is: a page the tester completes, a timer that must pass, a check on what
 * already happened, a state put in place in the sandbox, or what the investor app's own UI must do.
 */
export type RunnerKind = "page" | "timer" | "check" | "setup" | "app";

/** A step the flow runner or the tester performs; no message is sent. */
export interface RunnerStep {
  runner: RunnerKind;
  /** What to do, for the tester; may hold `{placeholders}`. */
  text: string;
  /** What should be seen once it is done. */
  expect?: string;
}

/** A block step; told apart by `runner` (see `isRunnerStep`). */
export type BlockStep = MessageStep | RunnerStep;

/** Reusable steps a skeleton chains, keyed by id in BLOCKS. */
export interface Block {
  title: string;
  steps: BlockStep[];
}

/** Whether a skeleton item applies, given the instance's placeholders. */
export type Condition = (p: Params) => boolean;

/** A skeleton item: a block id, a conditional or repeated block, or another skeleton inlined. */
export type SkeletonItem =
  | string
  // `if` decides; `cond` is the same condition in words, written into the pack (a function can't be);
  // `each` names a list placeholder whose entries are merged into the placeholders, one block per entry.
  | { block: string; if?: Condition; cond?: string; each?: string }
  | { skeleton: string; if?: Condition; cond?: string };

/** A flow's shape: the chain of blocks (and nested skeletons) a rule's instances expand into. */
export interface Skeleton {
  title: string;
  chain: SkeletonItem[];
}

/**
 * What a flow tests: a journey that should succeed, a message the participant must refuse, a
 * property read back and checked, or a failure path the participant must handle.
 */
export type FlowType = "main" | "refusal" | "check" | "failure";

/** One scheme, as the rules see it: reserved values dropped, EITHER split, defaults filled. */
export interface SchemeFacts {
  /** schemeId; `M-1`, `M-2` or `M-R` for a mock issuer's scheme. */
  id: string;
  /** kycMethodsAccepted, reserved values dropped. */
  kyc: string[];
  /** paymentModesAccepted. */
  pay: string[];
  /** vkycSequencing; EITHER becomes both timings. */
  vk: string[];
  /** vkycWindow (e.g. `P2BD`); empty when video KYC is not required. */
  vkw: string;
  /** maturityOptionsSupported. */
  mo: string[];
  /** payoutFrequencies. */
  pf: string[];
  /** entityClassesAccepted, reserved values dropped. */
  ec: string[];
  /** capabilities.nomination; `modes` is modesSupported. */
  nomination: { maxNominees: number; modes: string[] };
  /** autoRenewalSupported. */
  renew: boolean;
  /** sameDayCancellationAfterBooking.allowed. */
  sdc: boolean;
  /** etbCheckSupported: existing customers can book without new-to-bank checks. */
  etb: boolean;
  /** servicingActionsSupported, reserved values dropped. */
  svc: string[];
  /** The scheme's prematureWithdrawal terms, as declared. */
  pw: Record<string, unknown>;
  /** PARTIAL_WITHDRAWAL listed and partialWithdrawal.allowed true. */
  partial: boolean;
  /** kycWaiverRule, only when a waiver is available and video KYC is required (else it has no effect). */
  waiver: Record<string, unknown> | null;
  /** specialOffer, as declared. */
  offer: Record<string, unknown> | null;
  /** effectiveFrom / effectiveTo; empty when not declared. */
  effFrom: string;
  effTo: string;
  /** Reserved values the declaration listed, left out. */
  drop: string[];
  /** A scheme the mock issuer generates for an investor app under test. */
  gen?: boolean;
  /** The restricted mock scheme M-R. */
  restricted?: boolean;
  /** The field limit the first mock scheme's issuer declares. */
  fc?: { field: string; maxLength: number };
}

/** What every rule reads. */
export interface RuleContext {
  /** The issuer is under test (the mock plays the investor app). */
  iss: boolean;
  /** Declared action groups. */
  G: Set<string>;
  /** ParticipantCapabilities as declared. */
  C: Record<string, unknown>;
  /** Schemes that passed declaration validation. */
  SCH: SchemeFacts[];
  /** BOOKING declared. */
  B: boolean;
  /** The first unrestricted scheme. */
  S0: SchemeFacts | undefined;
  /** Union over schemes of KYC methods and payment modes. */
  U: { kyc: Set<string>; pay: Set<string> };
  /** Values the spec marks `x-fd-reserved-values`. */
  reserved: Set<string>;
  /** Adds a line to the generation trace. */
  log: (stage: string, text: string) => void;
  /** The placeholders every booking-style skeleton needs, for one scheme. */
  base: (s: SchemeFacts, o?: Params) => Params;
  /** Spec requests an investor app sends whose body carries `schema`, fewest `$ref` hops first. */
  carriers: (schema: string) => string[];
  /** The action group of a spec action. */
  groupOf: (action: string) => string;
}

/** One flow a rule asks for: its id, its name and reason for the tester, and its placeholders. */
export interface RuleInstance {
  /** The flow id; made unique by build.ts with a `-2`, `-3`, … suffix when two instances collide. */
  id: string;
  name: string;
  /** Why the flow is in the plan, in terms of the declaration. */
  why: string;
  /** Placeholder values the skeleton and its blocks are filled with. */
  p: Params;
  /** Overrides the rule's skeleton for this instance. */
  skeleton?: string;
  /** Coverage rows: [scheme, field, value]. */
  cov?: string[];
  /** More coverage rows, when one flow covers several declared values. */
  covs?: string[][];
}

/** Reads the declaration and says which flows to generate; written out to capability-map.yaml. */
export interface Rule {
  id: string;
  /** `participant`: run once for the session; `scheme`: run once per scheme. */
  level: "participant" | "scheme";
  /** The declared fields the rule reads, comma separated (split into a list in the pack). */
  reads: string;
  /** When it fires, in words; `run` is the executable form. */
  when: string;
  /** The skeleton its instances expand, unless an instance overrides it. */
  skeleton: string;
  type: FlowType;
  /** Engine scenario numbers this rule's flows exercise. */
  scenarios?: number[];
  /** Engine or transport features the flows need before they can run. */
  needs?: string[];
  /** The instances to generate; none when the rule does not apply. */
  run: (x: RuleContext, s: SchemeFacts) => RuleInstance[];
}
