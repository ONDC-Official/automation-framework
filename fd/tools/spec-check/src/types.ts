export type Severity = "error" | "warning" | "info";

export type Category =
  | "structure"
  | "references"
  | "actions"
  | "direction"
  | "modes"
  | "paths"
  | "examples"
  | "catalogue"
  | "enums"
  | "gateway";

export interface Finding {
  /** Stable rule id, e.g. `DIR-01`. */
  rule: string;
  severity: Severity;
  category: Category;
  /** JSON Pointer into the spec. */
  at: string;
  message: string;
}

export interface RuleDoc {
  rule: string;
  category: Category;
  /** What the rule checks, and the spec statement it rests on. */
  checks: string;
}
