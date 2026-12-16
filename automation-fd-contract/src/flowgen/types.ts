/**
 * flowgen: a participant's capability declaration becomes that session's test flows.
 *
 * Rules read declared fields and pick flow skeletons; skeletons chain blocks; blocks are the
 * steps, each a spec action (or a runner step such as a timer or a page the tester completes).
 * Ported from the standalone flow generator (FD 0.1.2) to FD 0.1.4.
 */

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

export type RunnerKind = "page" | "timer" | "check" | "setup" | "app";

/** A step the flow runner or the tester performs; no message is sent. */
export interface RunnerStep {
  runner: RunnerKind;
  text: string;
  expect?: string;
}

export type BlockStep = MessageStep | RunnerStep;

export interface Block {
  title: string;
  steps: BlockStep[];
}

export type Condition = (p: Params) => boolean;

/** A skeleton item: a block id, a conditional or repeated block, or another skeleton inlined. */
export type SkeletonItem =
  | string
  | { block: string; if?: Condition; cond?: string; each?: string }
  | { skeleton: string; if?: Condition; cond?: string };

export interface Skeleton {
  title: string;
  chain: SkeletonItem[];
}

export type FlowType = "main" | "refusal" | "check" | "failure";

/** One scheme, as the rules see it: reserved values dropped, EITHER split, defaults filled. */
export interface SchemeFacts {
  id: string;
  kyc: string[];
  pay: string[];
  /** vkycSequencing; EITHER becomes both timings. */
  vk: string[];
  vkw: string;
  mo: string[];
  pf: string[];
  ec: string[];
  nomination: { maxNominees: number; modes: string[] };
  renew: boolean;
  sdc: boolean;
  etb: boolean;
  svc: string[];
  pw: Record<string, unknown>;
  partial: boolean;
  waiver: Record<string, unknown> | null;
  offer: Record<string, unknown> | null;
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
  log: (stage: string, text: string) => void;
  /** The placeholders every booking-style skeleton needs, for one scheme. */
  base: (s: SchemeFacts, o?: Params) => Params;
  /** Spec requests an investor app sends whose body carries `schema`, fewest `$ref` hops first. */
  carriers: (schema: string) => string[];
  /** The action group of a spec action. */
  groupOf: (action: string) => string;
}

export interface RuleInstance {
  id: string;
  name: string;
  why: string;
  p: Params;
  /** Overrides the rule's skeleton for this instance. */
  skeleton?: string;
  /** Coverage rows: [scheme, field, value]. */
  cov?: string[];
  covs?: string[][];
}

export interface Rule {
  id: string;
  level: "participant" | "scheme";
  reads: string;
  when: string;
  skeleton: string;
  type: FlowType;
  /** Engine scenario numbers this rule's flows exercise. */
  scenarios?: number[];
  /** Engine or transport features the flows need before they can run. */
  needs?: string[];
  run: (x: RuleContext, s: SchemeFacts) => RuleInstance[];
}
