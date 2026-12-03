/** The FD workbench's fixed names: the domain, the website's api-service paths, and its own identities. */
import type { Role } from "@ondc-fd/fd-routes";

export const FD_DOMAIN = "ONDC:FIS14:FD";
export const FD_VERSION = "0.1.4";

/** The api-service paths the website shows ("Send your calls to …"). */
export const API_BASE = `/api-service/${FD_DOMAIN}/${FD_VERSION}`;
export const API_SEGMENT: Partial<Record<Role, string>> = { DEPOSIT_ISSUER: "seller", INVESTOR_APP: "buyer" };

/** The workbench's own subscriber ids and key ids, one per role it plays. */
export const WORKBENCH_IDS: Record<Role, { subscriberId: string; uniqueKeyId: string; type: string }> = {
  DEPOSIT_ISSUER: { subscriberId: "issuer.fd-workbench.local", uniqueKeyId: "wb-issuer-1", type: "BPP" },
  INDEX: { subscriberId: "index.fd-workbench.local", uniqueKeyId: "wb-index-1", type: "BPP" },
  INVESTOR_APP: { subscriberId: "investor-app.fd-workbench.local", uniqueKeyId: "wb-investor-app-1", type: "BAP" },
};
