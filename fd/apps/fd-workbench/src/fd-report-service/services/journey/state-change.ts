/**
 * A state the issuer states: no way out of a terminal state, a REJECTED application carries a coded
 * reason (and nothing else does), money held is never CANCELLED or REJECTED, and every
 * non-terminal state names who owes the next move and by when.
 */
import { isObj } from "../../../utils/json.ts";
import type { JourneyCheck } from "./journey-context.ts";
import { at, fundsRealised, msgOf, TERMINAL_STATES } from "./journey-context.ts";

export const stateChange: JourneyCheck = (m, l) => {
  const app = msgOf(m.body)["application"];
  if (m.action !== "on_application_state_change" || !isObj(app)) return null;
  const ptr = "/message/application";
  const out: string[] = [];
  const before = typeof app["applicationId"] === "string" ? l.applications.get(app["applicationId"]) : undefined;
  if (before && TERMINAL_STATES.includes(before.state) && app["state"] !== before.state && Number(app["version"]) > before.version) out.push(at(`application ${String(app["applicationId"])} was ${before.state}, a terminal state; it cannot move to ${String(app["state"])}`, `${ptr}/state`));
  if (app["state"] === "REJECTED") {
    const rejection = app["rejection"];
    if (!isObj(rejection)) out.push(at("a REJECTED application carries no rejection: it must carry a coded reason (FD-ERR-04)", `${ptr}/rejection`));
    else if (typeof rejection["reason"] !== "string") out.push(at("the rejection names no reason from the governed RejectionReason enum (FD-ERR-04)", `${ptr}/rejection/reason`));
  } else if (app["rejection"] !== undefined) out.push(at(`a rejection is present on an application that is ${String(app["state"])}, not REJECTED`, `${ptr}/rejection`));
  if (["REJECTED", "CANCELLED"].includes(String(app["state"])) && fundsRealised(l, app["applicationId"])) out.push(at(`funds were realised for application ${String(app["applicationId"])} and no deposit exists, so it moves to REFUND_PENDING (a refund trigger), never to ${String(app["state"])} with the investor's money held`, `${ptr}/state`));
  if (!TERMINAL_STATES.includes(String(app["state"]))) {
    if (typeof app["obligedParty"] !== "string" || app["obligedParty"].length === 0) out.push(at(`${String(app["state"])} names no obligedParty: every non-terminal state says who owes the next move`, `${ptr}/obligedParty`));
    if (typeof app["slaDeadline"] !== "string") out.push(at(`${String(app["state"])} names no slaDeadline: without one, nobody can tell when the state has overrun its SLA and an escalation is due`, `${ptr}/slaDeadline`));
    else if (!(Date.parse(app["slaDeadline"]) > Date.parse(m.at))) out.push(at(`slaDeadline ${app["slaDeadline"]} has already passed when the state is pushed (${m.at})`, `${ptr}/slaDeadline`));
  }
  return out;
};
