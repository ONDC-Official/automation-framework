# Key Concepts

Every participant on ONDC speaks one shared protocol, based on **Beckn**, the open-source decentralized commerce protocol that ONDC is built on. The core protocol is the same in every domain, so the same building blocks appear everywhere on the network.

---

## The actors

The network runs on a small set of actors — the buyer app (**BAP**), the seller app (**BPP**), the **Gateway**, and the **Registry**, each a **Network Participant (NP)** with a unique subscriber ID. These roles are defined in detail, with examples, in **[Roles & Participants](/developer-guide/docs/roles-and-participants)** — start there to learn who does what.

This page covers the remaining concepts that cut across every role, and ends with a glossary of the terms you will meet throughout the guide.

---

## Domains

A **domain** is a vertical with its own code and rules — for example `ONDC:RET10` (Grocery), `ONDC:LOG10` (Logistics) or `ONDC:FIS12` (Credit). The core protocol is identical in every domain; the domain code tells the network which catalog structure, flows and business rules apply. You pick the domain(s) you implement when you integrate, and the roles above behave the same way in each.

---

## Glossary — terms & acronyms

A quick reference for the protocol terms used across the guide. The network roles (NP, BAP, BPP, Gateway, Registry) live in [Roles & Participants](/developer-guide/docs/roles-and-participants); the full one-page summary of everything is on the [Cheat Sheet](/developer-guide/docs/cheat-sheet).

| Term | Definition |
| --- | --- |
| **Context** | Metadata envelope carried by every API request and callback |
| **Transaction ID** | Unique identifier that ties together all API calls of one transaction |
| **Message ID** | Unique identifier of one request and its callback (for example `search`–`on_search`); every unsolicited callback, such as `on_status`, has its own |
| **ACK** | Positive acknowledgment — request accepted for processing |
| **NACK** | Negative acknowledgment — request rejected with error details |
| **IGM** | Issue & Grievance Management — APIs for complaints and their resolution |
| **RSF** | Reconciliation & Settlement Framework — APIs for financial reconciliation |
| **NO** | Network Observability — transaction log monitoring framework |
| **Ed25519** | Elliptic curve signing algorithm used to sign requests |
| **X25519** | Elliptic curve algorithm used for encryption between NPs, where a use case requires it |
| **Subscriber ID** | The FQDN-based unique identifier of a Network Participant |
