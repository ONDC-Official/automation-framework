---
title: Grievance
sidebar_position: 17
description: A complaint linked to its subject and the journey stage it arose at, routed to ONDC IGM.
---

# Grievance

The investor app raises a grievance, on the investor's behalf, against the issuer. It is
a first-class surface with its own state machine, not a mailbox.

## One direction per action

The ONDC gateway decides where a message goes from its action name alone: an `on_*`
action goes issuer → investor app, any other action investor app → issuer, and
`bap_id` / `bpp_id` never swap. An action sent in the other direction would be delivered
straight back to its sender. So every grievance action has exactly one direction:

| Who | Sends |
|---|---|
| **Investor app → issuer** | `grievance_raise`, `grievance_update` (more information, accepting or rejecting a resolution, escalating), `grievance_read`, `sla_escalation` |
| **Issuer → investor app** | `on_grievance_raise` and `on_grievance_update` (acknowledgements), `on_grievance_status` (progress, resolution, escalation), `on_sla_escalation` |

The schema enforces it: every action without `on_` must carry `fdEnvelope.originatorRole:
INVESTOR_APP`, and every `on_*` action `DEPOSIT_ISSUER`, so a message sent the wrong way is
rejected rather than quietly returned to its sender.

A dispute between participants — an issuer's complaint about an investor app, say — is
not an FD message; it goes to ONDC IGM directly. A grievance against the investor app
itself stays with the investor app and IGM.

## Every grievance knows what it is about

Every grievance references its subject — `applicationId`, `depositId` or
`servicingRequestId` — **and** the journey stage at which it arose.

This is made possible by the identifier model, and was impossible under the original
requirements, which had no application identifier at all. "Something went wrong while I
was applying" is not a routable complaint.

A grievance carries the **full state history of its subject**, so the
resolving party is not reconstructing the journey from screenshots.

## Categories and severity

Categories with a defined default owner each: discovery / mis-selling,
quote deviation, booking failure, payment or refund, KYC, servicing, payout, tax and
documents, data protection.

Severity tiers with distinct SLAs. **Money-stuck grievances are top
severity by definition** — an investor whose funds have left their account with no
deposit in existence does not queue behind a document request.

## States

`RAISED` → `ACKNOWLEDGED` → `IN_PROGRESS` → `RESOLVED` → `CLOSED`

with `ACTION_REQUIRED` and `ESCALATED_IGM` as branches. Online dispute resolution is
defined as an escalation target but not yet supported — see the [Roadmap](./roadmap.md).

```mermaid
stateDiagram-v2
    direction LR
    [*] --> RAISED : grievance_raise
    RAISED --> ACKNOWLEDGED : 1 business day
    ACKNOWLEDGED --> IN_PROGRESS : on_grievance_status
    IN_PROGRESS --> ACTION_REQUIRED : more information needed
    ACTION_REQUIRED --> IN_PROGRESS : supplied
    IN_PROGRESS --> RESOLVED
    IN_PROGRESS --> ESCALATED_IGM : SLA breached
    ESCALATED_IGM --> RESOLVED
    RESOLVED --> CLOSED
    CLOSED --> [*]

    classDef good fill:#D5E8D4,stroke:#82B366,color:#1b3a1b
    classDef wait fill:#FFE6CC,stroke:#D79B00,color:#3a2a0b
    class RESOLVED,CLOSED good
    class ACTION_REQUIRED,ESCALATED_IGM wait
```

## Routing

Routing is to **ONDC IGM**. Both N-01 and N-02 name a nodal officer in
the Registry, so escalation has an addressee rather than a support queue.

## Actions

| Action | Mode | SLA |
|---|---|---|
| [`grievance_raise`](./api/raise-grievance.api.mdx) | `ASYNC_ACK_CALLBACK` | Acknowledgement 1 business day; resolution per category, published |
| [`grievance_read`](./api/read-grievance.api.mdx) | `SYNC` | — |
| [`grievance_update`](./api/update-grievance.api.mdx) | `ASYNC_ACK_CALLBACK` | — |
| [`on_grievance_status`](./api/on-grievance-status.api.mdx) | `WEBHOOK` | — |
| [`on_sla_escalation`](./api/on-sla-escalation.api.mdx) | `WEBHOOK` | — |
| [`sla_escalation`](./api/sla-escalation.api.mdx) | `WEBHOOK` | — |

## SLA escalation is automatic

No application may occupy a non-terminal state beyond its SLA without an escalation
being emitted: [`on_sla_escalation`](./api/on-sla-escalation.api.mdx) when the issuer
reports the investor app's overrun, [`sla_escalation`](./api/sla-escalation.api.mdx) when
the investor app reports the issuer's. Escalation does not wait for someone to notice.
