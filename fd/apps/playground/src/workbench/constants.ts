/** The workbench engine's timings. */

/** How long a flow's status record lives in Redis. */
export const FLOW_STATUS_TTL = 5 * 60 * 60;
/** How long FD's directives, read from automation-db, are cached. */
export const DIRECTIVES_TTL_MS = 60 * 1000;
/** How long an expectation (a participant's first request starting a flow) waits. */
export const EXPECTATION_MS = 5 * 60 * 1000;
/** How long a transaction's records are kept once it goes quiet: the life of the workbench's state in Redis (keeper.ts). */
export const MAX_IDLE_MS = 30 * 24 * 3600 * 1000;
