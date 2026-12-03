/** DISCOVERY: the investor app's queries, sent to the index. */
import type { JsonObject } from "@ondc-fd/fd-transport";
import { obj, parse } from "../../../../utils/json.ts";
import type { Builder } from "../build-context.ts";

export const discovery: Record<string, Builder> = {
  async discovery_schemes_query({ t, c, k, sim }) {
    const e = await k.send("discovery_schemes_query", sim.compose("discovery_schemes_query"), { to: t.index });
    const first = obj((obj(parse(e.responseBody)["message"])["results"] as JsonObject[] | undefined)?.[0]);
    if (typeof first["schemeId"] === "string") c.discovered = { schemeId: first["schemeId"], rateCardId: String(first["rateCardId"]), issuerSubscriberId: String(first["issuerSubscriberId"]) };
    return e;
  },
  discovery_scheme_read: ({ t, k, needDiscovered }) => k.send("discovery_scheme_read", {}, { to: t.index, params: { schemeId: needDiscovered().schemeId } }),
  discovery_ratecard_read: ({ t, k, needDiscovered }) => k.send("discovery_ratecard_read", {}, { to: t.index, params: { rateCardId: needDiscovered().rateCardId } }),
  discovery_capability_read: ({ t, c, k }) => k.send("discovery_capability_read", {}, { to: t.index, params: { subscriberId: c.discovered?.issuerSubscriberId ?? t.issuer.subscriberId } }),
};
