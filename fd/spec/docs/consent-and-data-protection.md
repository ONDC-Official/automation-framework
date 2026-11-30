---
title: Consent and Data Protection
sidebar_position: 10
description: Purpose-scoped, evidenced, revocable consent — and the gating rule that keeps an investor's PAN away from issuers they never chose.
---

# Consent and Data Protection

**DP-9 — data flows late and minimally.** Indicative rates reach an investor with no
investor data disclosed at all. A binding quote carries the minimum needed to price it.
Identity enters the journey only once an issuer has been chosen.

## Consent is a first-class object

```
Consent { consentId, applicationId | depositId, grantedBy, grantedTo,
          purpose, dataCategories[], validFrom, validUntil,
          state,            // REQUESTED | GRANTED | DECLINED | EXPIRED | WITHDRAWN
          capturedBy, capturedAt, capturedMode, evidenceRef }
```

See [`Consent`](./api/schemas/consent.schema.mdx) and the
[Consent actions](./api/consent.tag.mdx).

## Purposes are a closed enum

`ELIGIBILITY_CHECK` · `KYC` · `ACCOUNT_VERIFICATION` · `DEPOSIT_BOOKING` ·
`SERVICING` · `TAX_REPORTING`

A participant may request only what its declared purpose requires. There is no
"general" or "other" purpose, and adding one would defeat the enum.

## The gating rule

:::danger the ETB check is gated
An issuer-side PAN lookup may occur **only after** the investor has selected that
issuer's product **and** granted consent naming that issuer.

**Never during discovery, and never across multiple issuers on one investor action.**
:::

Why this is a hard rule rather than guidance: without it, an investor browsing rates
would have their PAN — and their shopping behaviour — disclosed to issuers they never
chose, with no consent artefact anywhere. Purpose-scoped consent and discovery that
carries no investor data together make that impossible by construction rather than
merely discouraged.

## Evidence

Every consent carries verifiable evidence: timestamp, mode, capturing
participant, and **the exact text version presented**.

A consent record that cannot reproduce what the investor was shown is not evidence of
consent.

## Withdrawal

Consent withdrawal is supported through
[`consent_withdraw`](./api/withdraw-consent.api.mdx), with defined
consequences **per purpose** — including the cases where withdrawal cannot unwind a
completed regulated action.

Those cases are stated **at capture time**, not discovered at withdrawal time. An
investor withdrawing `KYC` consent on a booked deposit is told, before granting it,
that the issuer's regulatory retention obligation survives the withdrawal.

Withdrawal is `ASYNC_ACK_CALLBACK` with a **1 business day** SLA.

## Retention and minimisation

| Rule | |
|---|---|
| **Minimisation** | Purpose limitation and minimisation — a participant may request only what its declared purpose requires |
| **Retention** | Declared **per data category**. Default: **abandoned application data purged within 30 days** unless a cited regulatory obligation applies |
| **Fiduciary** | Data-fiduciary responsibility is allocated explicitly between N-01 and N-02, per data category, and **published** |

The last one matters more than it reads. "Who is the data fiduciary for the KYC
document set" is a question two participants will answer differently under pressure
unless it was settled in writing beforehand.

## What an investor app must not do

- Present an indexed rate as a bookable commitment
- Send a PAN to an issuer the investor has not selected
- Fan one investor action out to multiple issuers' ETB checks
- Hold a consent artefact without the text version it was granted against
- Retain abandoned application data past the declared window
