---
title: Identity and KYC
sidebar_position: 11
description: KYC methods as a declared enum, the dual-callback contract, and VKYC sequencing with a published window.
---

# Identity and KYC

## The issuer remains responsible

N-02 remains **solely responsible** for KYC and AML compliance and for
accepting or rejecting any assertion, **whoever produced it**.

Nothing in this protocol moves regulatory responsibility. What it does is make the
*method* a declared, extensible value rather than a hard-coded assumption.

## Methods are a declared enum

| Method | Status |
|---|---|
| `ISSUER_HOSTED` | **Active** — the default, and the only method an issuer must support |
| `CKYC_LOOKUP` | Active |
| `EXISTING_RELATIONSHIP` | Active |
| `NETWORK_KYC_PROVIDER` | Not yet supported |
| `AA_MEDIATED` | Not yet supported |

This release keeps issuer-hosted KYC as the default: the regulatory position is unchanged
and no issuer is asked to do anything new. Making it *one value in a declared enum* is
what lets a later release to add portable and partner-performed KYC **without a protocol
revision**.

`CKYC_LOOKUP` has a defined contract — what a hit returns, which subsequent steps it
removes, and what the investor is shown.

## The dual-callback contract

:::danger both legs, always
Issuer-hosted KYC must **both**

(a) redirect the investor's browser back to N-01 with the outcome, **and**

(b) send a server-to-server status callback carrying the same outcome.

**Never one alone.**
:::

Either leg alone leaves journeys stuck. A browser redirect that the investor closes
mid-flight loses the outcome; a server callback alone leaves the investor staring at a
page that never updates. Both legs carry the same outcome, so whichever arrives first
moves the application forward.

The server-to-server leg is [`on_kyc_status`](./api/on-kyc-status.api.mdx).

### Both legs, drawn

```mermaid
sequenceDiagram
    autonumber
    actor I as Investor
    participant A as Investor App
    participant B as Deposit Issuer

    A->>B: kyc_initiate
    B-->>A: ACK
    B-->>A: on_kyc_initiate with hostedUrl
    A->>I: open the issuer-hosted flow
    I->>B: completes identity verification

    par Browser leg
        B->>A: redirect to redirectUrl with the outcome
    and Server leg
        B->>A: on_kyc_status webhook, same outcome
    end

    Note over A: whichever arrives first is authoritative, the second is an idempotent duplicate keyed on message_id
    A->>A: application moves to KYC_COMPLETE
```

## Submission and processing are separate

A form or document set may be **re-submitted with corrections without
restarting the application**.

An investor who uploaded a blurred address proof corrects that one artefact. They do
not re-enter a name, a PAN, an amount and a tenure.

## The ETB / NTB check

[`eligibility_check`](./api/check-eligibility.api.mdx) returns one of
`ETB_CHECK_PENDING` · `ETB_CONFIRMED` · `NTB_CONFIRMED` · `BLOCKED`, subject to the
[consent gating rule](./consent-and-data-protection.md#the-gating-rule). Support is
**declared, not discovered**, and the SLA is 30 seconds.

`ETB_CONFIRMED` unlocks the abbreviated journey — see
[the abbreviated flow](./deposit-journey.md#the-etb-abbreviated-flow).

`BLOCKED` means the issuer will not proceed — a frozen or dormant relationship, or a
customer it will not onboard through this channel. Stop the journey with this issuer.
Where the issuer discloses why, `blockReason` carries `RELATIONSHIP_FROZEN`,
`RELATIONSHIP_DORMANT` or `CHANNEL_NOT_PERMITTED`, and `remedy` tells the investor what to
do. `blockReason` may be absent: some blocks cannot be explained.

:::danger Never answer NTB_CONFIRMED for a customer you will not serve
It sends them through KYC, a video call and funding, only to be rejected — often after
their money has moved.
:::

## VKYC sequencing

VKYC sequencing is declared **per scheme** with a **published** SLA
window.

| | |
|---|---|
| Declared on | `SchemeCapabilities.vkycSequencing` |
| Values | `BEFORE_FUNDING` · `AFTER_FUNDING` |
| Window | Issuer-declared, **≤ 2 business days** |
| If missed | Application moves to `REFUND_PENDING`, with an obliged party and its own SLA |

### Where the video call is, while funds wait

While an application is in `VERIFICATION_PENDING` it carries a `VKYC` entry in
`stageStatus`, with a status and an `obligedParty`:

| Stage status | Who owes the next move | What the investor app does |
|---|---|---|
| `PENDING` · `INITIATED` · `IN_PROGRESS` | Investor | Nudge the investor |
| `RETRY_REQUIRED` | Investor | Ask the investor to repeat the call — nothing new is needed |
| **`AWAITING_ISSUER_REVIEW`** | **Issuer** | **Escalate to the issuer, not the investor** |
| `SUCCESSFUL` | — | Wait for `on_deposit_booked` |
| `FAILED` · `EXPIRED` | — | Expect `REFUND_PENDING` |
| `SKIPPED` | — | VKYC was waived |

`AWAITING_ISSUER_REVIEW` is the maker-checker gap: the investor has finished the call and
the issuer's auditor has not acted. It is where stuck deposits sit, and without it that
state looks identical to an investor who has not started.

VKYC progress lives on `StageStatus`, not on `KycStatus` — the latter records how an
assertion ended, not where it currently stands.

:::note Why the window must be published
An undisclosed window is unenforceable, and invisible to an investor whose money has
already left their account. Publishing it, machine-readably, is what makes it an
obligation the network can measure.
:::

## Declarations and identifiers

| Rule | |
|---|---|
| **FATCA-CRS** | A **typed declaration object** with a version reference, not an ambiguous document attribute |
| **`FORM_60`** | A **first-class identifier type**, not a special case of "PAN missing" |

## Reading standing before assembling a party

[`kyc_status_read`](./api/read-kyc-status.api.mdx) lets an investor app read the KYC standing an issuer already holds for a party, **scoped to
that issuer**, before assembling the party.

Without it, an app collects a full document set and only then discovers the issuer had
valid KYC on file. The read is `SYNC` with a P95 ≤ 5s target — a core banking lookup, not a
cache read.

**The answer is indicative.** It comes back in an unsigned `SYNC` response, so use it to plan
the journey, not to settle it. What binds is what the issuer signs: `on_kyc_initiate`, the
`on_kyc_status` webhook and the application's stage status. Where they differ from the read,
follow them.

### An undetermined answer is not a negative one

`kycRecord` has three values, and the third one matters:

| Value | Meaning |
|---|---|
| `HELD` | The issuer holds a completed, currently valid KYC record |
| `NOT_HELD` | The issuer asserts it holds none |
| `UNDETERMINED` | The issuer could not establish the position — a timeout, or an unavailable upstream |

:::danger UNDETERMINED is not NOT_HELD
An issuer whose lookup did not answer returns `UNDETERMINED`. It **must not** return
`NOT_HELD`, which is a positive assertion that this investor has no valid KYC with it.

An investor app receiving `UNDETERMINED` **must not** infer new-to-bank. Doing so sends a
fully verified returning investor into a full journey with a video call — the exact outcome
this action exists to prevent.
:::

On `UNDETERMINED`, the defined next step is
[`eligibility_check`](./api/check-eligibility.api.mdx): it asks the same underlying question
asynchronously within 30 seconds, so it can absorb a lookup this synchronous read cannot.
Where the issuer expects the position to resolve shortly it sets `retryAfter`, and the app
may re-read instead.

Both paths exist because the alternative is worse. An SLA an issuer cannot meet gets met by
answering quickly and wrongly, and a fast wrong answer here costs a booking.
