# Seam contract v1 (draft — sign off in D0)

> **Under review (2026-12-15).** An engineering review found that §3 (L3 as `validate`), §4 (runner config inline in
> the UI entry), §6 (`FD_FLOWS` key and DB) and the flow-id format are wrong as written. It also found that the investor-app
> mock schemes can't be served by the engine. Do not code O3/O4 against those sections until they are corrected.
> Review: https://claude.ai/artifact/DST1jGSG8DkH9qHjkCjqah (findings F1–F6, F10).

The interfaces where Vidit's track and ours meet. **Both tracks code against this file, not against each other's
branches.** After D0 sign-off, a change here needs both owners. Every shape below is either already in Vidit's code
(file named) or new and FD-only.

Guiding choice: **a generated flow is exactly what `fd-protocol/spec/to_pwb.py` writes for a fixed flow.** Then the
runner, the mock's FD hook, the engine and the report treat generated and fixed flows alike, and his code needs no
change for directives or expects.

---

## 1. Runner config of one flow — `MockRunnerConfig` (exists)

Reference implementation: `journey_flow()` in `fd-protocol/spec/to_pwb.py` (Vidit's PR #7). Type:
`MockRunnerConfig` in `automation-mock-playground-service` (`@ondc/automation-mock-runner` 1.3.56,
`dist/lib/types/mock-config.d.ts`).

```jsonc
{
  "meta": { "domain": "ONDC:FIS14:FD", "version": "0.1.4", "flowId": "S-1/booking/A" },
  "transaction_data": { "transaction_id": "00000000-0000-4000-8000-000000000000",
                        "latest_timestamp": "1970-01-01T00:00:00.000Z" },
  "steps": [
    {
      "api": "application_confirm",            // x-fd-action from the spec
      "action_id": "application_confirm_1",    // _1, _2… when an action recurs
      "owner": "BAP",                          // BAP = investor app sends, BPP = issuer sends (on_* actions)
      "responseFor": "application_create_1",   // from x-fd-in-reply-to; null otherwise
      "unsolicited": false,
      "description": "Confirm the application (UPI, no nominee)",
      "mock": {
        "generate": "<base64>",      // FIXED: to_pwb.py GENERATE — return sessionData.fd_draft || defaultPayload
        "validate": "<base64>",      // GENERATED: the step's L3 expect (section 3); to_pwb.py writes always-valid
        "requirements": "<base64>",  // FIXED: to_pwb.py REQUIREMENTS
        "defaultPayload": {          // spec example for the action, plus:
          "fdScenario": { … }        // section 2 — only when the step deviates or needs inputs
        },
        "saveData": {}, "inputs": {}
      }
    }
  ],
  "transaction_history": [], "validationLib": "", "helperLib": ""
}
```

`config-cache.getMockRunnerConfig` overwrites `transaction_data.bap_id/bpp_id/bap_uri/bpp_uri` with the workbench's
FD identity (his `isFdDomain` branch). The generator does not set them.

## 2. Step directives — `fdScenario` (exists: Vidit's decision D-4)

Type `FdScenario`: `automation-fd-contract/src/engine/scenario.ts`. Read by the mock (`fdScenarioOf`,
`automation-mock-playground-service/src/fd/context.ts`), stripped before sending (`stripFdScenario`).

| Generator directive | Written as | Engine side |
|---|---|---|
| scheme | `userInputs.schemeId` | investor app: quote_request, reads |
| KYC method | `userInputs.method` (+ `vkycRequested`) | kyc_initiate |
| payment mode | `userInputs.paymentMode` | payment_instruct |
| nominee / no nominee | `userInputs.nomination` / `userInputs.noNominee` | nominee_register |
| eligibility (existing customer) | `userInputs.eligibilityStatus` (`ETB_CONFIRMED`, `NTB_CONFIRMED`) | issuer: on_eligibility_check |
| payment outcome | `userInputs.paymentState`, `failureCode` | issuer: on_payment_status |
| application outcome | `userInputs.state`, `rejectionCode`, `rejectionMessage`, `fieldPath`, `refundTrigger` | issuer: on_application_state_change |
| refund outcome | `userInputs.refundId`, `refundState`, `failureCode` | issuer: on_refund_status |
| re-quote | `userInputs.requote` | quote_request |
| participant must refuse | `expectError: "<FD code>"` | investor app role |
| stale version / wrong digest | `staleVersion`, `wrongDigest` | investor app role |
| repeat a message | `retry`, `deliveries` | both |
| out of order / late snapshot | `outOfOrder`, `staleSnapshot` | both / issuer |
| don't send | `withhold` | playground |
| **break the signature** | `breakSignature: true` (**new**, O8) | fd-transport hook point |

The full `userInputs` key list is in `automation-fd-contract/README.md` ("`userInputs` keys, by action").
A directive this table doesn't cover needs a contract change, not a private field.

## 3. Structured expect (L3) → the step's `validate` script (new, generated)

The generator compiles each block step's expect into the runner's own `validate(targetPayload, sessionData)` script.
The engine's L2 judgement (`observeIncomingFd`) runs first; `validate` adds only what the step itself requires.

```ts
// what the generator compiles from (kept on the flow for the report, see 4)
type StepExpect =
  | { ack: true; callback?: string; state?: string; fields?: Record<string, unknown> }  // e.g. state: "FUNDING_PENDING"
  | { error: string };                                                                  // e.g. "FD-PRODUCT-0011"

// compiled script contract (runner): return { valid, code, description }
function validate(targetPayload, sessionData) { /* generated: compare targetPayload to StepExpect */ }
```

Rules: the script reads only `targetPayload` and `sessionData` (sandboxed: no crypto, no I/O); signatures, digests and
versions stay with the engine (L2).

## 4. UI flow entry — what `flowConfigs` holds (exists, shape from config-service)

ui-backend's `createSessionService` stores `flowConfigs = { [flow.id]: flow }` from config-service `/ui/flow`. For FD
those entries come from `flows/index.yaml` written by `to_pwb.py`. Generated flows use the same entry, plus FD-only
fields:

```jsonc
{
  "type": "playground", "id": "S-1/booking/A", "usecase": "FIXED DEPOSIT",
  "tags": ["WORKBENCH", "REPORTABLE"],
  "description": "Booking, S-1: issuer-hosted KYC, UPI, video KYC after funding, no nominee",
  "config": { /* section 1 */ },
  "fd": {                                  // new, FD only; ignored by Beckn code
    "rule": "R20", "skeleton": "booking", "variant": "A", "scheme": "S-1",
    "kind": "main",                        // main | failure | refusal | check
    "scenarioIds": [1],                    // Vidit's catalogue numbers (SCENARIO_FLOW_IDS) — report matches on these
    "requirementIds": ["FD-REQ-…"],
    "expects": { "application_confirm_1": { "ack": true, "state": "FUNDING_PENDING" } }
  }
}
```

## 5. `POST /mock/playground/fd/flows` (new, O3)

```ts
interface FdFlowsRequest {
  sessionId: string;
  domain: "ONDC:FIS14:FD";
  version: string;                         // "0.1.4"
  role: "DEPOSIT_ISSUER" | "INVESTOR_APP"; // the participant under test
  subscriber: { id: string; url: string };
  declaration: FdDeclaration;              // section 7
}
interface FdFlowsResponse {                // 200
  flows: UiFlowEntry[];                    // section 4
  plan: { covered: string[]; gaps: { requirementId: string; why: string }[] };
  warnings: { path: string; check: string; message: string }[];   // e.g. reserved value left out
  hashes: { specSha: string; tableHash: string; packSha: string; declarationSha: string };
}
interface FdFlowsError {                   // 422: declaration refused; no flows stored
  errors: { path: string; check: string; message: string }[];     // path is a JSON pointer into the declaration
}
```

Behaviour: idempotent per session — same `declarationSha` returns the stored result; a different declaration for the
same session is a `409` (start a new session). Runner configs are stored under `FD_FLOWS::<sessionId>` (section 6)
before `200` is returned.

## 6. Keys

| Key | Where | Value | TTL | Writer → reader |
|---|---|---|---|---|
| `FD_FLOWS::<sessionId>` | Redis DB 1 (beside config-cache) | `{ [flowId]: MockRunnerConfig }` | session life (48 h) | `/fd/flows` → config-cache (hook point) |
| session `capabilityDeclaration` | Redis DB 0 session entry | the declaration | session | ui-backend → report-service (`FD_DECLARATION_KEY`, exists) |
| session `subscriberId` | same | registry subscriber id | session | ui-backend → engine |
| session `fdPlan`, `fdHashes` | same + Mongo session record | section 5 `plan`, `hashes` | session / kept | ui-backend → report, UI |

## 7. Declaration (input)

Spec shapes, flow-shaping fields only (anything else is ignored):

```ts
interface FdDeclaration {
  participant: {                // from spec Participant + ParticipantCapabilities
    role: "DEPOSIT_ISSUER" | "INVESTOR_APP";
    actionGroups: string[];     // spec x-fd-action-groups values
    capabilities: Record<string, unknown>;   // e.g. kycMethodsAccepted, paymentModesAccepted, etbCheckSupported, slaCommitments, fieldConstraints
  };
  schemes?: {                   // issuer only; from spec Scheme + SchemeCapabilities
    schemeId: string;
    maturityOptionsSupported: string[]; payoutFrequencies: string[];
    capabilities: Record<string, unknown>;   // kycMethodsAccepted, paymentModesAccepted, vkycSequencing, vkycWindow, kycWaiverRule, nomination, servicingActionsSupported, …
    [k: string]: unknown;       // prematureWithdrawal, effectiveFrom/To, specialOffer
  }[];
}
```

Field names follow spec 0.1.4 (`nomination` object, not `nominationSupported`). Exact list: the generator's
capability map — see [FLOW-GENERATOR.md](FLOW-GENERATOR.md).

## 8. Internal headers and routes (exist — do not change)

`X-Pwb-Internal-Key`, `X-Pwb-Fd-Route`, `-Path-Params`, `-Method`, `-Path`, `-Replay`, `-Scenario`, `-Gate-Error`
(`automation-mock-playground-service/src/fd/constants.ts`); `GET /api-service/fdRoutes?domain&version`
(config-service #943); audit fields `inReplyTo`, `fdReplay`, `durationMs` (recorder #6).

## Change log

| Date | Change |
|---|---|
| 2026-12-15 | v1 draft. Directives moved onto Vidit's existing `fdScenario`; L3 as generated `validate` scripts. |
