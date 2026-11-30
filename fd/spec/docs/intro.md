---
title: Introduction
sidebar_position: 1
slug: /intro
description: An FD-native protocol for two parties to discover, price, book and service a term deposit on the ONDC network.
---

# Introduction

The **ONDC Fixed Deposit Protocol** defines the wire contract by which two network
participants — an **Investor App** (`INVESTOR_APP`, N-01) and a **Deposit Issuer**
(`DEPOSIT_ISSUER`, N-02) — discover, price, book and service a term deposit.

:::info Draft for review
This documentation describes the protocol as it stands today. What is coming next is on
the [Roadmap](./roadmap.md).
:::

## Fixed deposits on an open network

A fixed deposit is India's most widely held financial instrument and its most closed
distribution channel. An investor who wants to compare rates across issuers compares
them by hand, on a dozen websites, and then opens an account with whichever issuer
they happened to reach. Rates that differ by 80 basis points across issuers of
identical insurance coverage go uncompared, because there is no surface on which to
compare them.

The network's proposition is narrow and testable:

- **Compare like for like.** Every indexed rate carries a mandatory `effectiveYield`
  alongside the headline `interestRate`, so a quarterly-compounding 7.1% and an
  annually-compounding 7.25% can be ranked honestly.
- **The rate you were quoted is the rate you get.** A `Quote` is binding within its
  validity window, and deviation is a measurable protocol violation rather than a
  customer-service outcome.
- **Your money never touches the network.** Funds move investor → issuer directly.
  No participant, no app, no gateway and no partner holds or routes them.
- **The deposit is yours, not the app's.** Any investor app the investor authorises
  can read and service the deposit — not only the app that booked it.

## How it fits the ONDC network

The protocol **conforms to ONDC shared infrastructure**. It does not introduce a
parallel identity system, a second signing scheme or its own routing layer — a
participant that is already onboarded to ONDC brings its existing Registry record,
keys and gateway arrangements with it.

| Shared infrastructure | How FD uses it |
|---|---|
| **ONDC Registry** | Participant identity, signing keys, endpoints and the nodal officer contact. Resolution is through `v2.0/lookup` on `subscriber_id` + `unique_key_id` |
| **Signing scheme** | Ed25519 signatures over a BLAKE-512 digest of the raw request body, in the `Authorization` header |
| **Gateway** | Relays carry `X-Gateway-Authorization` alongside the originator's `Authorization`, so accountability survives the hop |
| **ONDC context** | `context` on every body — the routing fields the gateway reads, under ONDC's own names. FD adds nothing to it |
| **ONDC Tunnel** | Where a participant's perimeter requires a single stable counterparty |
| **Catalog index** | Operated by the network, queried by investor apps for products and rates |
| **ONDC IGM** | Grievance routing and escalation |

Everything in that table is inherited as-is. What the FD protocol adds on top is the
second layer: the `fdEnvelope`, the named actions, the deposit object model and the
journeys built from them. See [Protocol Overview](./protocol-overview.md).

## What is FD-native

A fixed deposit is a multi-year, consent-bearing, regulated contract between a
depositor and a licensed deposit-accepting entity. The protocol is shaped around that,
and four things follow from it:

- **A quote binds.** Pricing is a first-class object with a validity window and a closed
  list of conditions under which it holds.
- **The application has its own life.** It has an identifier, a state machine and a
  resume path, and every state names the party responsible for moving it forward and
  the window they have.
- **The deposit outlives the booking.** Accruals, payouts, TDS, maturity, renewal and
  closure are typed lifecycle events, and every post-booking instruction is a typed
  servicing request with its own SLA.
- **Nothing load-bearing is untyped.** Every value the protocol depends on has a schema.
  Extension is through versioned, namespaced bundles.

## Where to go next

| If you want to | Read |
|---|---|
| Know who is on the network and what each does | [Participant Roles](./participant-roles.md) |
| Understand the objects the protocol moves | [Protocol Components](./protocol-components.md) |
| Sign and verify a request | [Auth and Security](./auth-and-security.md) |
| Know why the protocol is shaped this way | [API Design Principles](./api-design-principles.md) |
| Follow a deposit from browse to booked | [The Deposit Journey](./deposit-journey.md) |
| Start building | [Get Started](./getting-started/index.md) |
| Look up an action or a schema | [API Reference](./api/ondc-fixed-deposit-protocol.info.mdx) |
