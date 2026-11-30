---
title: Receiving callbacks and webhooks
sidebar_position: 5
description: The one endpoint everything asynchronous arrives on, the nine webhooks you must implement, and the one you send.
---

# Receiving callbacks and webhooks

Most of what the issuer tells you arrives asynchronously. Build this before you need
it — a missing handler shows up as an application that never moves.

## Two things arrive, on one endpoint

| | Opened by | Declared as |
|---|---|---|
| **Callback** | Your own `ASYNC_ACK_CALLBACK` request | The operation's `callbacks` block |
| **Webhook** | Nothing of yours — the issuer pushes it | A top-level webhook |

Both `POST` to `{bap_uri}/{action}`, under the base URI you send as `context.bap_uri`.
Dispatch on `context.action`.

## The handler

```
POST /fd/v0.1/callbacks/{action}

1. Verify the signature against the sender's Registry record  → else PROTOCOL error
2. Check context.timestamp + context.ttl                      → else PROTOCOL error
3. Look up context.message_id
     seen before? → replay the original Ack. Do nothing else.
4. Correlate: fdEnvelope.correlation carries applicationId,
   quoteId, depositId, servicingRequestId, grievanceId,
   and applicationVersion on anything carrying an application
5. Return 200 with an Ack — quickly
6. Process out of band — and drop an application snapshot whose
   version is lower than one you already hold
```

:::warning Acknowledge fast, process later
A slow handler causes the issuer to retry. Retries are how idempotency bugs reach
production. Acknowledge in milliseconds; do the work on a queue.
:::

## The nine webhooks you receive

You must implement every one whose action group you declared.

| Webhook | Group | What it means for your UI |
|---|---|---|
| [`on_kyc_status`](../../api/on-kyc-status.api.mdx) | `BOOKING` | KYC outcome — the server leg of the dual-callback contract |
| [`on_deposit_booked`](../../api/on-deposit-booked.api.mdx) | `BOOKING` | The deposit exists. Put it in the portfolio **within 1 business day** |
| [`on_payment_status`](../../api/on-payment-status.api.mdx) | `BOOKING` | Funding realised, failed or reversed |
| [`on_refund_status`](../../api/on-refund-status.api.mdx) | `BOOKING` | Refund initiated, in progress, completed or failed |
| [`on_action_required`](../../api/on-action-required.api.mdx) | `BOOKING` | The journey has stalled. Surface the action and its deadline |
| [`on_application_state_change`](../../api/on-application-state-change.api.mdx) | `BOOKING` | The application moved state |
| [`on_lifecycle_event`](../../api/on-lifecycle-event.api.mdx) | `SERVICING` | Something happened to a deposit — including `PARTIALLY_WITHDRAWN`, which carries the deposit as it now stands. Reflect **within 1 business day** |
| [`on_grievance_status`](../../api/on-grievance-status.api.mdx) | `GRIEVANCE` | The issuer progressed, resolved or escalated a grievance you raised. Answer a resolution with `grievance_update` |
| [`on_sla_escalation`](../../api/on-sla-escalation.api.mdx) | `GRIEVANCE` | An obligation breached its published SLA |

You also **send** one: [`sla_escalation`](../../api/sla-escalation.api.mdx), when the issuer has overrun its SLA. It goes to the issuer, not to you, because an `on_*` action always travels issuer → investor app.

## The paired callbacks

Every `ASYNC_ACK_CALLBACK` action you send has an `on_*` partner carrying the result.
The `202` you get back carries **only an `ACK`** — no business outcome. Code that reads
a booking result from an acknowledgement reads nothing.

`on_consent_withdraw` · `on_application_create` · `on_eligibility_check` ·
`on_party_submit` · `on_kyc_initiate` · `on_kyc_assertion_submit` · `on_account_link` ·
`on_nominee_register` · `on_application_confirm` · `on_application_cancel` ·
`on_payment_instruct` · `on_payment_report` · `on_servicing_request` ·
`on_grievance_raise` · `on_grievance_update`

Each is documented on its parent action's page in the
[API reference](../../api/ondc-fixed-deposit-protocol.info.mdx).

## Idempotency, from the receiving side

The issuer will redeliver. Assume it.

- Key on `context.message_id`, not on your own correlation id.
- A repeat must produce **no second effect** — no second portfolio row, no second push
  notification, no second ledger entry.
- Store the acknowledgement you sent and replay it.

## Don't poll what is pushed

Every state change reaches you. Polling `application_read` on a timer is wasted load
and slower than the push. Use the reads for a screen the investor opened, or to
reconcile after downtime.

## Verify before moving on

- [ ] Every webhook in every declared group has a handler
- [ ] Signature and `ttl` verified on inbound callbacks
- [ ] A redelivered `message_id` produces no second effect
- [ ] Handler acknowledges in milliseconds and processes out of band
- [ ] `on_deposit_booked` lands the deposit in the portfolio within 1 business day
- [ ] `on_action_required` surfaces the action type and deadline to the investor

Next: [Portfolio and servicing](./portfolio-and-servicing.md).
