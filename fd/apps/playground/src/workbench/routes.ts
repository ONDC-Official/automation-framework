/**
 * The FD workbench's answers to the website's backend, in place of a Beckn domain's mock service
 * (FD's flows come from its build, served by the config service like any domain's):
 *
 *   POST /control/workbench/mock/flows/new              the mock service's flows/new
 *   POST /control/workbench/mock/flows/proceed          the mock service's flows/proceed
 *   GET  /control/workbench/mock/flows/current-status   the mock service's flows/current-status
 *   POST /control/workbench/report?sessionId=&user_id=  the report service's generate-report (report/)
 *
 * Responses are the mock's: the result itself (sendSuccess with a simple body); a refusal is HTTP
 * 200 with a NACK and error 31001; a missing session or transaction is HTTP 500.
 */
import type { JsonObject } from "@ondc-fd/fd-edge";
import type { Role } from "@ondc-fd/fd-routes";
import type { WorkbenchEngine } from "./engine.ts";
import { HttpError, NackError } from "./engine.ts";
import { ReportError } from "./report/index.ts";

/** The report for a session (report/): `{ html, flowResults }`. */
export type ReportFn = (sessionId: string, body: JsonObject, userId?: string) => Promise<unknown>;

export const FD_DOMAIN = "ONDC:FIS14:FD";
export const FD_VERSION = "0.1.4";

/** The api-service paths the website shows ("Send your calls to …"). */
export const API_BASE = `/api-service/${FD_DOMAIN}/${FD_VERSION}`;
export const API_SEGMENT: Partial<Record<Role, string>> = { DEPOSIT_ISSUER: "seller", INVESTOR_APP: "buyer" };

type Reply = (status: number, body: unknown) => void;

export async function workbenchRoute(engine: WorkbenchEngine, method: string, sub: string, url: URL, body: () => Promise<JsonObject>, reply: Reply, report?: ReportFn): Promise<void> {
  try {
    if (method === "POST" && sub === "/report" && report) {
      const sessionId = url.searchParams.get("sessionId");
      if (!sessionId) return reply(400, { error: "sessionId is required" });
      return reply(200, await report(sessionId, await body(), url.searchParams.get("user_id") ?? undefined));
    }
    if (method === "POST" && sub === "/mock/flows/new") return reply(200, await engine.newFlow(await body()));
    if (method === "POST" && sub === "/mock/flows/proceed") return reply(200, await engine.proceed(await body()));
    if (method === "GET" && sub === "/mock/flows/current-status") {
      const sessionId = url.searchParams.get("session_id");
      const tx = url.searchParams.get("transaction_id");
      if (!sessionId || !tx) return reply(400, { success: false, errorCode: "GEN_002", message: "Missing required parameters", details: { details: ["transaction_id", "session_id"] } });
      return reply(200, await engine.currentStatus(sessionId, tx));
    }
    reply(404, { error: `no workbench endpoint ${method} ${sub}` });
  } catch (e) {
    if (e instanceof NackError) return reply(200, { message: { ack: { status: "NACK" } }, error: { type: "SNP", code: "31001", message: e.message } });
    if (e instanceof HttpError) return reply(e.status, { success: false, errorCode: "GEN_000", message: e.message });
    if (e instanceof ReportError) return reply(e.status, { error: `Failed to generate report: ${e.message}` });
    reply(500, { success: false, errorCode: "GEN_000", message: (e as Error).message });
  }
}
