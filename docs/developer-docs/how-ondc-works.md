# How ONDC Works

An ONDC transaction moves through three broad stages. The Gateway takes part only in the first one; everything after that is direct between the buyer app (BAP) and the seller app (BPP).

**Discovery.** The buyer app sends a `search`. The Gateway broadcasts it to the relevant seller apps. Each seller app replies with its catalog via `on_search`, sent directly back to the buyer app.

**Order.** The buyer app and seller app now talk directly. The buyer app sends `select`, `init` and `confirm` to build and place the order, and the seller app responds to each and confirms the order.

**Fulfillment.** Once the order is placed, the seller app sends fulfillment updates and status callbacks (for example `on_status`) directly to the buyer app, which can also poll with `status`.

---

## How the participants connect

```mermaid
flowchart TB
    subgraph NET[" "]
        direction LR
        BAP["<b>Buyer app (BAP)</b><br/><small>sends search, select, init,<br/>confirm, status, ...</small>"]:::bap
        GW["<b>Gateway (BG)</b><br/><small>broadcasts search</small>"]:::gw
        BPP["<b>Seller apps (BPP)</b><br/><small>send catalogs and callbacks</small>"]:::bpp
        BAP -- "search" --> GW
        GW -- "search" --> BPP
        BPP -- "on_search, direct" --> BAP
        BAP <-- "select … confirm, status, …<br/>every later call, direct" --> BPP
    end
    R[("<b>Registry</b><br/><small>subscriber IDs, URLs, public keys</small>")]:::reg
    NET -. "every app looks up the others' keys and URLs" .-> R
    style NET fill:none,stroke:none
    classDef bap fill:#3b82f61a,stroke:#3b82f6,stroke-width:1.5px
    classDef bpp fill:#10b9811a,stroke:#10b981,stroke-width:1.5px
    classDef gw fill:#f59e0b1a,stroke:#f59e0b,stroke-width:1.5px
    classDef reg fill:#8b5cf61a,stroke:#8b5cf6,stroke-width:1.5px
```

> **Colour key**, the same in every diagram of this guide: **blue** = buyer app (BAP), **green** = seller app (BPP), **amber** = Gateway, **violet** = Registry.

The Gateway is used only for `search`. Every other call goes directly between the buyer app and the seller app, and every app checks the Registry to find the other's URL and verify its signature.

---

## Where to Go Next

> The one-page map of the whole guide — every concept, role, API and reference in one place — is the **[Cheat Sheet](/developer-guide/docs/cheat-sheet)**. Start there if you want the full picture at a glance.

Otherwise, follow the path in order:

| Step | To Learn About | See |
| --- | --- | --- |
| 1 | Signing and encryption keys, and how identity works on the network | [Signing & Verification → Key Pairs](/developer-guide/docs/signing-and-verification) |
| 2 | Creating and verifying the `Authorization` header (hands-on) | [Signature Playground](/developer-guide/docs/auth-tool-playground) |
| 3 | How a complete transaction works and the protocol architecture | [Protocol](/developer-guide/docs/protocol-context) |
| 4 | Every API, the `context` object and payload structure | [API Reference](/developer-guide/docs/api-reference) |
| 5 | The Registry, lookup and the Gateway | [Registry](/developer-guide/docs/registry) · [Gateway](/developer-guide/docs/gateway) |
| 6 | Pushing transaction logs to ONDC | [Network Observability](/developer-guide/docs/network-observability) |
| 7 | City codes, `NACK` error codes and other lookups | [Cheat Sheet](/developer-guide/docs/cheat-sheet) |
| 8 | Flows, payloads and rules of a specific domain | **Explore by Domain** |
