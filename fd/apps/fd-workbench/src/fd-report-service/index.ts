/**
 * What Generate Report calls (the Beckn report service's job).
 * Other parts import from here, never from the files inside.
 */
export { reportRoute } from "./report-routes.ts";
export { generateReport } from "./services/report-service.ts";
