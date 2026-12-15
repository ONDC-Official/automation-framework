<!-- Exported 2026-12-15 from the published build plan. From now on this file is the source of truth: edit it here. -->

# Interfaces (detail)

> **Pending [SEAM-CONTRACT v2](../SEAM-CONTRACT.md) (draft, 15 Dec, not signed):** flow ids, the `FD_FLOWS` key and Redis DB, L3 handling (`validate` scripts), the UI entry shape, the declaration shape and hook H2's placement described here are v1. v2 changes them; this page is converted after sign-off (tracker P0-13).

## POST /sessions (FD fields)

ui-frontend → ui-backend · `changed`

Today's body plus `subscriberId` and `declaration`. Both are ignored unless `domain` is `ONDC:FIS14:FD`. ui-backend stores the declaration on the session as `capabilityDeclaration`, the key Vidit's report-service already reads (`FD_DECLARATION_KEY`).

```jsonc
{
  "domain": "ONDC:FIS14:FD", "version": "0.1.4",
  "npType": "BPP",                       // Issuer under test
  "subscriberUrl": "https://fd.examplebank.in/fd/v0.1",
  "subscriberId":  "fd.examplebank.in",  // new, FD only
  "declaration": { "participant": {...}, "capabilities": {...},
                   "schemes": [ {"schemeId": "S-1", ...} ] }   // new, FD only
}
```

## POST /mock/playground/fd/flows

ui-backend → playground mock · `new`

Declaration checks, then the generator. Idempotent per session: a second call with the same `declarationSha` returns the stored result; a different declaration is refused (start a new session).

```jsonc
// request
{ "sessionId": "pda5oF…", "role": "DEPOSIT_ISSUER",
  "subscriber": {"id": "fd.examplebank.in", "url": "https://…"},
  "domain": "ONDC:FIS14:FD", "version": "0.1.4", "declaration": {...} }
// 200
{ "flows": [ {"id": "S-1/booking/A", "title": "…", "type": "main",
              "rule": "R20", "tags": ["REPORTABLE"]} ],
  "plan":  { "covered": 41, "gaps": [ {"req": "FD-REQ-…", "why": "…"} ] },
  "warnings": [ "S-1 kycMethodsAccepted AA_MEDIATED is reserved in 0.1.4" ],
  "hashes": { "specSha": "…", "tableHash": "…", "packSha": "…", "declarationSha": "…" } }
// 422  { "errors": [ {"path": "/schemes/0/paymentModes", "code": "DV-03", "msg": "…"} ] }
```

## FD_FLOWS::<sessionId>

mock (Redis DB 1) · `new`

One runner config per flow, in the exact shape `getMockRunnerConfig` returns today, so the runner needs no change. TTL = session life; deleted with the session.

```jsonc
{ "S-1/booking/A": { "meta": {"domain": "ONDC:FIS14:FD", "version": "0.1.4",
                              "flowId": "S-1/booking/A"},
                     "transaction_data": {...},
                     "steps": [ {"action": "application_confirm", "actor": "np",
                                 "expect": {"ack": true, "state": "FUNDING_PENDING"}},
                                {"action": "on_application_confirm", "actor": "mock",
                                 "mock": {"defaultPayload": {"fdScenario": {...}}}} ] } }
```

## Step directives

runner step → mock FD hook → engine draft · `exists`

Vidit's decision D-4: a step's `mock.defaultPayload.fdScenario` steers the engine and is never sent. His mock already reads it (`fdScenarioOf`) and passes `userInputs` into the draft. The generator only writes it; no engine or mock change. Structured expects become the step's `validate` script.

```jsonc
"mock": { "defaultPayload": { "fdScenario": {
   "userInputs": { "schemeId": "S-1", "method": "ISSUER_HOSTED",
                   "paymentMode": "UPI", "noNominee": true },
   "expectError": "FD-PRODUCT-0011",      // or staleVersion, wrongDigest,
   "retry": true } },                     //    outOfOrder, staleSnapshot, deliveries
  "generate": "<b64: return sessionData.fd_draft || defaultPayload>",
  "validate": "<b64: generated L3 check of this step's expect>" }
```

## Internal X-Pwb-* headers

FD API service ⇄ mock · `exists`

Vidit's: `X-Pwb-Internal-Key`, `-Fd-Route`, `-Fd-Path-Params`, `-Fd-Method`, `-Fd-Path`, `-Fd-Replay`, `-Fd-Scenario`, `-Fd-Gate-Error`. fd-gate strips them from anything a participant sends; fdtransport strips them before signing out.

## GET /api-service/fdRoutes

config-service → mock, report, UI · `exists`

The route table from `build_meta.meta.fdRoutes` (config-service PR #943). Add: `GET /api-service/fdSpec` beside it, so no service mounts the spec file.

```jsonc
GET /api-service/fdRoutes?domain=ONDC:FIS14:FD&version=0.1.4
→ { tableHash, routes: [60] }
```

## Audit to recorder

fd-gate → recorder · `changed`

Vidit's fields `inReplyTo`, `fdReplay`, `durationMs`. Change: `cache_ttl_seconds` = session life (today 0, so the recorder's 300 s default applies).

