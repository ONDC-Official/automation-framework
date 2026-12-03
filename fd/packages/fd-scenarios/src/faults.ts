/**
 * Deliberate deviations a scenario sends, each with a label kept in the evidence. Before-signing
 * faults edit the built message (the workbench then skips its own schema check); after-signing
 * faults change the bytes once the signature has been made over the original.
 */
import type { JsonObject, OutboundFault } from "@ondc-fd/fd-transport";
import { istTimestamp } from "@ondc-fd/fd-signing";

const ctxOf = (body: JsonObject) => body["context"] as JsonObject;

export const faults = {
  /** Scenario 17: the body changes after it was signed. */
  tamperAfterSigning: (from = '"500000.00"', to = '"500001.00"'): OutboundFault => ({
    label: "body changed after signing",
    afterSigning: (raw) => {
      if (!raw.includes(from)) throw new Error(`nothing to tamper: ${from} is not in the body`);
      return raw.replace(from, to);
    },
  }),

  /** Scenario 18: sent an hour after its timestamp, with a 30-second ttl. */
  expiredTtl: (): OutboundFault => ({
    label: "ttl expired",
    beforeSigning: (b) => Object.assign(ctxOf(b), { timestamp: istTimestamp(new Date(Date.now() - 3_600_000)), ttl: "PT30S" }),
  }),

  /** Scenario 47: the ONDC gateway reads the action from the URL; a dot would be a file extension. */
  dottedAction: (): OutboundFault => ({
    label: "dotted action name",
    beforeSigning: (b) => {
      ctxOf(b)["action"] = String(ctxOf(b)["action"]).replace("_", ".");
    },
  }),

  /** Scenario 48: Context.version is digits and dots only. */
  version: (v: string): OutboundFault => ({ label: `context.version ${v}`, beforeSigning: (b) => void (ctxOf(b)["version"] = v) }),

  /** Scenario 49: a plain-http callback or provider URI. */
  httpUri: (field: "bap_uri" | "bpp_uri"): OutboundFault => ({
    label: `http:// in ${field}`,
    beforeSigning: (b) => void (ctxOf(b)[field] = String(ctxOf(b)[field]).replace(/^https:/, "http:")),
  }),

  /** Scenario 50: the provider left out of the context. */
  dropContext: (...fields: string[]): OutboundFault => ({
    label: `${fields.join(" and ")} left out`,
    beforeSigning: (b) => {
      for (const f of fields) delete ctxOf(b)[f];
    },
  }),

  /** Scenario 51: the context names another action than the path's. */
  actionNot: (action: string): OutboundFault => ({ label: `context.action ${action} on another action's path`, beforeSigning: (b) => void (ctxOf(b)["action"] = action) }),

  /** Scenario 60: a body over the 8 MiB limit. */
  oversize: (bytes = 8 * 1024 * 1024 + 1024): OutboundFault => ({
    label: `body over 8 MiB (${bytes} bytes of padding)`,
    beforeSigning: (b) => {
      const m = b["message"] as JsonObject;
      m["padding"] = "x".repeat(bytes);
    },
  }),

  /** A body the workbench means to send even though its own schema check would stop it. */
  edit: (label: string, change: (body: JsonObject) => void): OutboundFault => ({ label, beforeSigning: change }),
};
