/**
 * The checks on FD messages beyond the schema: L1 rules (JVAL) and the flow's own L2 checks.
 * Other parts import from here, never from the files inside.
 */
export { runTests } from "./l1/jval.ts";
export type { JvalTest } from "./l1/jval.ts";
export { CHECKS } from "./l2/checks/check-list.ts";
export { judge } from "./l2/judge.ts";
