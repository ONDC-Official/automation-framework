# Cheat Sheet

Everything in the guide on one page — the actors, the concepts, the keys, the API flow and the lookups — each with a pointer to where it is covered in full. Use it as a quick reference, or as your **map of where to go next**.

---

## The actors at a glance

| Actor | Role | Full page |
| --- | --- | --- |
| **BAP** (Beckn Application Platform) | Buyer-side app — sends `search`, `select`, `init`, `confirm`, `status` for consumers | [Roles & Participants](/developer-guide/docs/roles-and-participants) |
| **BPP** (Beckn Provider Platform) | Seller-side app — returns catalogs, confirms orders, sends fulfillment updates | [Roles & Participants](/developer-guide/docs/roles-and-participants) |
| **Gateway (BG)** | Broadcasts a BAP's `search` to relevant BPPs; takes part **only** in discovery | [Gateway](/developer-guide/docs/gateway) |
| **Registry** | Trust anchor — stores every NP's subscriber ID, URLs, domains and public keys | [Registry](/developer-guide/docs/registry) |
| **Network Participant (NP)** | Any registered entity on the network; each has a unique **subscriber ID** | [Roles & Participants](/developer-guide/docs/roles-and-participants) |

> **BAP = buyer app, BPP = seller app.** Across the API walkthrough and payloads, the seller app is referred to as **BPP** and the buyer app as **BAP**.

---

## The transaction, end to end

```mermaid
flowchart LR
    BAP["Buyer app (BAP)"]:::bap -- "search" --> GW["Gateway"]:::gw
    GW -- "search" --> BPP["Seller app (BPP)"]:::bpp
    BPP -- "on_search (direct)" --> BAP
    BAP <-- "select · init · confirm · status (direct)" --> BPP
    classDef bap fill:#3b82f61a,stroke:#3b82f6,stroke-width:1.5px
    classDef bpp fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
    classDef gw fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
```

| Stage | Calls | Who |
| --- | --- | --- |
| **Discovery** | `search` → `on_search` | BAP → Gateway → BPPs → BAP |
| **Order** | `select` · `init` · `confirm` (+ `on_` callbacks) | BAP ↔ BPP (direct) |
| **Fulfillment** | `status` · `on_status`, `update`, `cancel`, `track` | BAP ↔ BPP (direct) |

Full request/response structure: [API Reference](/developer-guide/docs/api-reference) · the protocol envelope: [Protocol → Context](/developer-guide/docs/protocol-context).

---

## Security & keys

| Item | What it is | Full page |
| --- | --- | --- |
| **Signing keys** | Ed25519 key pair — sign every request/callback; public key in Registry | [Signing & Verification](/developer-guide/docs/signing-and-verification) |
| **Encryption keys** | X25519 key pair — only where a use case requires encryption | [Signing & Verification](/developer-guide/docs/signing-and-verification) |
| **Digest** | `Base64( BLAKE-512( request_body ) )` | [Signing & Verification](/developer-guide/docs/signing-and-verification) |
| **Signing string** | `(created)` + `(expires)` + `digest` | [Signing & Verification](/developer-guide/docs/signing-and-verification) |
| **`keyId`** | `subscriber_id` + `unique_key_id` + algorithm, in the `Authorization` header | [Signing & Verification](/developer-guide/docs/signing-and-verification) |
| **Try it live** | Generate & verify signatures, build the header by hand | [Signature Playground](/developer-guide/docs/auth-tool-playground) |

```text
Authorization: Signature keyId="<subscriber_id>|<unique_key_id>|ed25519",
  algorithm="ed25519", created="<ts>", expires="<ts>",
  headers="(created) (expires) digest", signature="<base64>"
```

---

## Glossary — terms & acronyms

| Term | Definition |
| --- | --- |
| **Domain** | A vertical with its own code and rules — `ONDC:RET10` (Grocery), `ONDC:LOG10` (Logistics), `ONDC:FIS12` (Credit) |
| **Context** | Metadata envelope carried by every API request and callback |
| **Transaction ID** | Ties together all API calls of one transaction |
| **Message ID** | Identifies one request and its callback (e.g. `search`–`on_search`) |
| **ACK / NACK** | Positive / negative acknowledgment of a request |
| **Subscriber ID** | FQDN-based unique identifier of a Network Participant |
| **Ed25519 / X25519** | Signing / encryption elliptic-curve algorithms |
| **BLAKE-512** | Hash used to compute the request-body digest before signing |
| **IGM** | Issue & Grievance Management — complaints and resolution APIs |
| **RSF** | Reconciliation & Settlement Framework — financial reconciliation APIs |
| **NO** | Network Observability — transaction-log monitoring framework |

---

## Lookups

| Need | Where |
| --- | --- |
| City codes for `context.city` | [City & State Codes](/developer-guide/docs/city-state-codes) |
| `NACK` error codes | [Error Codes](/developer-guide/docs/error-codes) |
| Common questions | [ONDC FAQs](/developer-guide/docs/ondc-FAQs) |
| Open-source signing utilities & SDKs | [SDKs & Utilities](/developer-guide/docs/sdks-and-utilities) |

---

## Where to go next — the journey

1. **[About ONDC](/developer-guide/docs/about-ondc)** — what the network is and why it is open.
2. **[Key Concepts](/developer-guide/docs/key-concepts)** & **[Roles & Participants](/developer-guide/docs/roles-and-participants)** — the actors and the shared vocabulary.
3. **[How ONDC Works](/developer-guide/docs/how-ondc-works)** — one transaction, end to end.
4. **[Signing & Verification](/developer-guide/docs/signing-and-verification)** → **[Signature Playground](/developer-guide/docs/auth-tool-playground)** — keys first, then build and verify the `Authorization` header.
5. **[Protocol](/developer-guide/docs/protocol-context)** & **[API Reference](/developer-guide/docs/api-reference)** — the envelope and every API.
6. **[Registry](/developer-guide/docs/registry)** · **[Gateway](/developer-guide/docs/gateway)** · **[Network Observability](/developer-guide/docs/network-observability)** — the infrastructure you integrate against.
7. **Explore by Domain** — the flows, payloads and rules of the industry you are implementing.
