/**
 * The FD workbench's answer to the website's Generate Report, in place of a Beckn domain's report
 * service (the report service's routes/reportRoutes.ts):
 *
 *   POST /control/workbench/report?sessionId=&user_id=   the report service's generate-report
 */
import type { JsonObject } from "@ondc-fd/fd-transport";
import { HttpError, NackError } from "../fd-mock-service/index.ts";
import { ReportError } from "./services/report-service.ts";

/** The report for a session (services/report-service.ts): `{ html, flowResults }`. */
export type ReportFn = (sessionId: string, body: JsonObject, userId?: string) => Promise<unknown>;

type Reply = (status: number, body: unknown) => void;

/** Answers `POST /report`; returns false for anything else (the flow routes answer it, or 404). */
export async function reportRoute(method: string, sub: string, url: URL, body: () => Promise<JsonObject>, reply: Reply, report: ReportFn): Promise<boolean> {
  if (!(method === "POST" && sub === "/report")) return false;
  try {
    const sessionId = url.searchParams.get("sessionId");
    if (!sessionId) {
      reply(400, { error: "sessionId is required" });
      return true;
    }
    reply(200, await report(sessionId, await body(), url.searchParams.get("user_id") ?? undefined));
  } catch (e) {
    // The same answers as before the split: the report's own error, a mock-service error (a flow that cannot be loaded), anything else.
    if (e instanceof NackError) reply(200, { message: { ack: { status: "NACK" } }, error: { type: "SNP", code: "31001", message: e.message } });
    else if (e instanceof HttpError) reply(e.status, { success: false, errorCode: "GEN_000", message: e.message });
    else if (e instanceof ReportError) reply(e.status, { error: `Failed to generate report: ${e.message}` });
    else reply(500, { success: false, errorCode: "GEN_000", message: (e as Error).message });
  }
  return true;
}
