/** An action required is a stall, not a failure: its deadline is ahead, and the application waits in a stalled state (FD-STA-01). */
import { isObj } from "../../../utils/json.ts";
import type { JourneyCheck } from "./journey-context.ts";
import { at, msgOf } from "./journey-context.ts";

export const actionRequired: JourneyCheck = (m) => {
  if (m.action !== "on_action_required") return null;
  const msg = msgOf(m.body);
  const actions = Array.isArray(msg["actionRequired"]) ? (msg["actionRequired"] as unknown[]) : [];
  const out: string[] = [];
  actions.forEach((a, i) => {
    if (isObj(a) && typeof a["deadline"] === "string" && !(Date.parse(a["deadline"]) > Date.parse(m.at))) out.push(at(`the ${String(a["actionType"])} deadline ${a["deadline"]} has already passed when it is raised`, `/message/actionRequired/${i}/deadline`));
  });
  const app = msg["application"];
  if (!isObj(app)) return out;
  const types = actions.map((a) => String(isObj(a) ? a["actionType"] : a));
  const stalled = new Set(["ACTION_REQUIRED"]);
  if (types.includes("COMPLETE_VKYC")) ["VERIFICATION_PENDING", "KYC_PENDING"].forEach((s) => stalled.add(s));
  if (types.includes("RE_QUOTE")) stalled.add("QUOTE_EXPIRED");
  if (!stalled.has(String(app["state"]))) out.push(at(`an action required is a stall, not a failure: the application is ${String(app["state"])}, where ${types.join(", ")} leaves it ${[...stalled].join(" or ")} (FD-STA-01)`, "/message/application/state"));
  return out;
};
