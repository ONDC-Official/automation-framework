# Seam contract v2 (DRAFT — not signed)

> **Status (2026-12-15): v2 draft, written by our track, not yet signed by Vidit (task P0-03, gate G0).** It replaces
> v1 §3 (L3 as `validate`), §4 (runner config inline in the UI entry), §6 (`FD_FLOWS::<sessionId>` in DB 1), §7 (nested
> declaration) and the flow-id format, all found wrong against the code. Until it is signed, **do not merge** code that
> depends on the sections marked *v2*. Local POC work on stacked branches may code against them.
> Evidence: engineering review (https://claude.ai/artifact/DST1jGSG8DkH9qHjkCjqah), execution tracker
> (https://claude.ai/artifact/1vgToxoRrWoftKBvsXB54L), change register (https://claude.ai/artifact/E3tysq22P4UXuBBw81qyBT).

The interfaces where Vidit's track and ours meet. **Both tracks code against this file, not against each other's
branches.** After sign-off, a change here needs both owners. Every shape below either already exists in Vidit's code
(file named) or is new and FD-only (marked *v2*).

Guiding choice (unchanged from v1): **a generated flow is what `fd-protocol/spec/to_pwb.py` writes for a fixed flow.**
The runner, the mock's FD hook, the engine and the report then treat generated and fixed flows alike.

## 0. Baseline this contract was checked against

| Piece | Revision |
|---|---|
| `@ondc/fd-contract` | `automation-fd-contract/` on `users/jainrisha/fd-plan-poc` at `7014317` (version `0.0.0`). Byte-identical to the 20 Nov snapshot `635544d`; upstream commit not yet recorded (P0-12) |
| Spec | `automation-fd-contract/test/fixtures/ondc-fd-protocol.yaml`, `info.version: 0.1.4-draft` |
| Mock (#43) | `feat/fd-workbench` `d0c2422` |
| Report (#453) | `feat/fd-workbench` `68787ae`. **Not consistent with the fd-contract above:** its FD tests give 53 pass / 6 fail (`certification.test.ts`) against it, dominated by `fd_answer_times` (engine scenario 103) missing from the test's BOOKING plan. The mock (#43) passes 137/137. Which engine #453 targets is a blocker (DECISIONS open #9) |
| ui-backend (#865) | `feat/fd-workbench` `d84710df` |
| config-service (#943) | `feat/fd-workbench` `29f7113c` |
| fd-gate (beckn-plugins #21) | `feat/fd-workbench` `78e800a` |

---

## 1. Runner config of one flow — `MockRunnerConfig` (exists)

Reference implementation: `journey_flow()` in `fd-protocol/spec/to_pwb.py` (Vidit's PR #7). Type: `MockRunnerConfig`
(`@ondc/automation-mock-runner` 1.3.56; the mock validates with `MockPlaygroundConfigSchema`,
`src/types/mock-runner-types.ts`).

```jsonc
{
  "meta": { "domain": "ONDC:FIS14:FD", "version": "0.1.4", "flowId": "fd~3f9a1c0b7e21~R20~SCH-1.A" },   // v2 id, §8
  "transaction_data": { "transaction_id": "00000000-0000-4000-8000-000000000000",
                        "latest_timestamp": "1970-01-01T00:00:00.000Z" },
  "steps": [
    {
      "api": "application_confirm",            // x-fd-action from the spec
      "action_id": "application_confirm_1",    // _1, _2… when an action recurs
      "owner": "BAP",                          // BAP = investor app sends, BPP = issuer sends
      "responseFor": "application_create_1",   // from x-fd-in-reply-to; null otherwise
      "unsolicited": false,
      "description": "Confirm the application (UPI, no nominee)",
      "mock": {
        "generate": "<base64>",      // to_pwb.py GENERATE — return sessionData.fd_draft || defaultPayload
        "validate": "<base64>",      // v2: to_pwb.py VALIDATE, verbatim (§3). Never a generated script
        "requirements": "<base64>",  // to_pwb.py REQUIREMENTS, verbatim (§3)
        "defaultPayload": {          // spec example for the action, plus:
          "fdScenario": { … }        // §2 — only when the step deviates or needs inputs
        },
        "saveData": {}, "inputs": {}
      }
    }
  ],
  "transaction_history": [], "validationLib": "", "helperLib": ""
}
```

`config-cache.getMockRunnerConfig` overwrites `transaction_data.bap_id/bpp_id/bap_uri/bpp_uri` with the workbench's FD
identity (his `isFdDomain` branch, `config-cache.ts:212`). The generator does not set them.

## 2. Step directives — `fdScenario` (exists: Vidit's decision D-4; unchanged from v1)

Type `FdScenario`: `automation-fd-contract/src/engine/scenario.ts`. Read by the mock (`fdScenarioOf`,
`src/fd/context.ts`), stripped before sending.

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
| **break the signature** | `breakSignature: true` (**new**, O8, P6) | fd-transport hook point H5 |

The full `userInputs` key list is in `automation-fd-contract/README.md` ("`userInputs` keys, by action"). A directive
this table doesn't cover needs a contract change, not a private field.

## 3. Step scripts and expects (*v2*, replaces v1 §3)

- `mock.validate` and `mock.requirements` are the constants `VALIDATE` and `REQUIREMENTS` from `to_pwb.py:52–53`,
  copied verbatim (always valid, description "judged by @ondc/fd-contract").
- **Why:** a step whose `validate` returns `valid: false` makes the mock send a Beckn-shaped `on_<action>` error to the
  participant (`incoming-request-controller.ts:239` → `handleValidationFailure`, 315–357). FD SYNC calls and webhooks
  have no `on_` pair. FD async messages reach that path through `fd-controller.ts` (`next()` after observing).
- A step's structured expect is **data** on the UI entry, `fd.expects[action_id]` (§4):

```ts
type StepExpect =
  | { ack: true; callback?: string; state?: string; fields?: Record<string, unknown> }  // e.g. state: "FUNDING_PENDING"
  | { error: string };                                                                  // e.g. "FD-PRODUCT-0011"
```

- During the POC, only the engine judges (L2). Report-service judges `fd.expects` against recorded payloads from P6
  (task P6-04); its call site is inside hook H4 if possible, otherwise a sixth hook point that Vidit must agree first.

## 4. UI flow entry — what `flowConfigs` holds (*v2*, replaces v1 §4)

ui-backend's `createSessionService` stores `flowConfigs = { [flow.id]: flow }` (`sessionService.ts:22–37`). For
fixed flows these entries come from config-service `/ui/flow`, which returns `convertToFlowConfig(flow.config)` plus
`tags`, `description` and `id` (`config-service src/controllers/mockController.ts:5–11`). Generated entries have the
**same shape**, built by the mock with the same function, plus one FD-only block. The runner config itself is **not**
in the entry; it stays in Redis (§6).

```jsonc
{
  /* convertToFlowConfig(config) output, then: */
  "id": "fd~3f9a1c0b7e21~R20~SCH-1.A",
  "tags": ["WORKBENCH", "REPORTABLE"],
  "description": "Booking, SCH-1: issuer-hosted KYC, UPI, video KYC after funding, no nominee",
  "fd": {                                  // FD only; ignored by Beckn code
    "h12": "3f9a1c0b7e21",
    "rule": "R20", "skeleton": "booking", "variant": "A", "scheme": "SCH-1",
    "kind": "main",                        // main | failure | refusal | check
    "scenarioIds": [1],                    // engine catalogue numbers; the report matches on these (§9)
    "requirementIds": ["FD-REQ-…"],
    "expects": { "application_confirm_1": { "ack": true, "state": "FUNDING_PENDING" } }
  }
}
```

**Version rule:** the mock and config-service must run the same `@ondc/automation-mock-runner` version. Today the mock
locks 1.3.56; config-service has no lockfile and resolves `^1.3.56` at build time (D-10). A contract test compares
both conversions of `fd_booking` (T-C2).

## 5. `POST /mock/playground/fd/flows` (*v2*, new, O3)

```ts
// Header: X-Pwb-Internal-Key: <PWB_INTERNAL_KEY>   (required)
interface FdFlowsRequest {
  sessionId: string;
  domain: "ONDC:FIS14:FD";
  version: string;                         // "0.1.4"
  role: "DEPOSIT_ISSUER" | "INVESTOR_APP"; // the participant under test
  subscriber: { id: string; url: string };
  declaration: FdDeclarationV1;            // §7
}
interface FdFlowsResponse {                // 200
  flows: UiFlowEntry[];                    // §4
  plan: unknown;                           // the engine's certificationPlan(role, declaration) result (§9)
  warnings: { path: string; check: string; message: string }[];
  hashes: { specSha: string; tableHash: string; packSha: string; declarationSha: string };
}
interface FdFlowsError {                   // 4xx/5xx body
  errors: { path: string; check: string; message: string }[];   // path: JSON pointer into the request
}
```

| Status | When | Stored? |
|---|---|---|
| 200 | Generated, or the same `declarationSha` already bound to this session | yes / already |
| 400 | Request shape wrong, or `domain` is not FD | no |
| 401 | `X-Pwb-Internal-Key` missing or wrong (constant-time compare) | no |
| 409 | This session is already bound to a different `declarationSha` (start a new session) | no |
| 413 | Body over 256 KB `Content-Length`, chunked body, or more than 20 schemes | no |
| 422 | Declaration refused by declaration checks (DV) | no |
| 500 | Generator error, or generation over 5 s (worker stopped) | no |
| 503 | `PWB_INTERNAL_KEY` not configured on the mock (fails closed), or FD switched off (if D-5 adds a switch) | no |

Limits: 20 schemes and 300 flows, enforced inside the generator as well. Note: the mock's global
`express.json({limit:'8mb'})` (`server.ts:69`) parses the body before any route, so the 256 KB limit is a
`Content-Length` check until per-route parsers exist (P7-02).

Auth applies to `/fd/flows` from the start. It applies to Vidit's `/fd/replay` only after fd-gate sends the key on its
replay notice: today it sends only `Content-Type` (`fd-gate/replay.go:190–200`, task P1-12).

## 6. Keys (*v2*, replaces v1 §6)

All through the mock's **`cache0`** client: the workbench cache, Redis DB 0 by default (`REDIS_DB_0`,
`src/container/implementations/main.ts`). **Never `cache1`** (DB 1 by default, `REDIS_DB_1`): its config entries are
written without a TTL (`config-cache.ts:173`; `cache/redis-cache.ts:41–44`), and a miss there falls back to
config-service (`:133`–`:160`), which does not know generated flows.

**Only the existing cache interface** (`automation-mock-playground-service/src/cache/redis-cache.ts`: `get`, `set(key,
value, ttlSeconds)`, `setIfAbsent(key, value, ttlMs)`, `exists`, `delete`) is used. It has no hash or `EXPIRE`
operations, and changing it would touch Vidit's shared cache layer, which is not a hook point. So every key is a plain
string key with its own TTL. (Corrected 15 Dec from a hash with `EXPIRE` refresh: validation report VR-03.)

| Key | Value | TTL | Written with | Writer → reader |
|---|---|---|---|---|
| `FD_FLOW::<h12>::<flowId>` | one `MockRunnerConfig` (JSON) | 172800 s | `set(…, 172800)` | `/fd/flows` → config-cache (H2) |
| `FD_DECL::<h12>` | `{ declaration, role, version, packSha, tableHash }` | 172800 s | `set(…, 172800)` | `/fd/flows` → H2 regenerate-on-miss |
| `FD_SESSION::<sessionId>` | `{ h12, declarationSha }` | 172800 s | `setIfAbsent(…, 172800000)` (`SET … PX … NX`) | `/fd/flows` → `/fd/flows` (idempotency, 409) |
| session `capabilityDeclaration` | the declaration, **flat** (§7) | session | ui-backend → report-service (`FD_DECLARATION_KEY`, report `constants.ts:47`) |
| session `subscriberId` | registry subscriber id | session | ui-backend → engine |
| session `fdPlan`, `fdHashes` | §5 `plan`, `hashes` | session; also on the Mongo session record | ui-backend → report, UI |

**Why `FD_DECL`:** the runner's non-playground path loads configs without a session id
(`config-cache.ts:337–342` calls `getMockRunnerConfig(domain, version, flowId, usecaseId)`). Regenerating after a lost
`FD_FLOW` entry must therefore work from the flow id alone: `h12` (the second `~` field of the id, §8) →
`FD_DECL::<h12>` → generate. Generation is deterministic, so the same ids come back. If `FD_DECL` is also gone, H2 fails
that flow with "generated flow expired; start a new session". Beckn and fixed FD flows are unaffected.

**Bind algorithm** (content first, then the bind; corrected 15 Dec, validation report VR-04):

1. Generate, then write every `FD_FLOW::<h12>::<flowId>` and `FD_DECL::<h12>` with `set(…, 172800)`. These keys are
   content-addressed, so writing them again is harmless and also refreshes their TTL when another session shares them.
2. `setIfAbsent(FD_SESSION::<sid>, {h12, declarationSha}, 172800000)`.
3. If it was set: return 200. If not: read it. Same `declarationSha` → 200 with the same result (its flows are already
   stored, by step 1 of whichever call won). Different → 409.

Because the flows are stored before any session can point at them, a session never names a flow that isn't stored yet.

**Rollback** relies on the TTL. Do not delete with `deletePattern`, which runs `KEYS` on the shared Redis.

## 7. Declaration v1 (*v2*, replaces v1 §7)

**Flat**, in the engine's own `CapabilityDeclaration` shape (`automation-fd-contract/src/scenarios.ts:1078`), plus
three fields. The engine type has an index signature, so the extra fields need no change to Vidit's code.

```ts
import type { CapabilityDeclaration } from "@ondc/fd-contract";
interface FdDeclarationV1 extends CapabilityDeclaration {
  declarationVersion: 1;
  role: "DEPOSIT_ISSUER" | "INVESTOR_APP";
  actionGroups: string[];                  // top level — the report and certificationPlan read it here
  capabilities: Record<string, unknown>;   // ParticipantCapabilities: etbCheckSupported, slaCommitments, fieldConstraints,
                                           // servicingActionsSupported (= union of the schemes' lists, see below), …
  regulatoryLicence?: Record<string, unknown>;
  schemes?: {                              // issuer only: spec Scheme + SchemeCapabilities, flow-shaping fields only
    schemeId: string;
    maturityOptionsSupported: string[]; payoutFrequencies: string[];
    capabilities: Record<string, unknown>;   // kycMethodsAccepted, paymentModesAccepted, vkycSequencing, vkycWindow, kycWaiverRule, nomination, servicingActionsSupported, …
    [k: string]: unknown;
  }[];
}
```

**Why flat:** the report reads `actionGroups` only from the top level (`plan.ts:81–110`) and raises no problem for an
object without it. A nested `{participant:{actionGroups…}}` declaration is then planned as BOOKING-only. Proven with
the report's code at `68787ae` and the engine at `7014317`: all 6 golden declarations in the nested shape are planned
BOOKING-only (wrongly for 5), while the flat shape gets the declared action groups for all 6 (DECISIONS evidence). The
approved generator's own golden declarations are nested, so the writer converts them.

**Servicing actions at participant level** (added 15 Dec, validation report VR-02). The engine's plan reports a
declaration problem, which blocks certification, when `SERVICING` is declared but
`capabilities.servicingActionsSupported` is empty (`automation-fd-contract/src/scenarios.ts:1351–1352`). With the flat
shape this fired for golden G1 and G3, whose servicing actions are listed per scheme only. The spec has the field at
both levels: `ParticipantCapabilities.servicingActionsSupported` (optional, `ondc-fd-protocol.yaml:4657`) and
`SchemeCapabilities.servicingActionsSupported` (required, `:5493`), and `servicing_request_create` says the scheme
level is where an issuer declares them (`:2584`). **Rule:** the writer sets the participant-level list to the union of
the schemes' lists, and leaves each scheme's list unchanged. Open with Vidit and the spec owners: whether the engine
should read the scheme level (DECISIONS open #13).

**Declaration checks added by v2:** `actionGroups` must be present and non-empty (otherwise 422). The engine would
silently plan BOOKING.

`declarationSha` = sha256 of the JCS form of the stored declaration (after the servicing union is applied).

## 8. Flow ids (*v2*, replaces v1 ids)

`fd~<h12>~<rule>~<variant>`. `~` is only the separator: the fields use `[A-Za-z0-9._-]`, and any other character
in a scheme id (including `~`) is replaced by `-`. H2 takes `h12` as the second `~` field. (Corrected 15 Dec: the
earlier character set allowed `~` inside fields; validation report VR-07.)

`h12` = the first 12 hex digits of `sha256(declarationSha | role | packSha | tableHash | flowgenVersion)`.

**Why:** the runner cache key is `domain::version::flowId::usecase`, with no session (`config-cache.ts:69`, `:320`).
Content-addressed ids keep two sessions apart unless their configs are identical, in which case sharing is safe.
Including the pack, the route table and the generator version means a new pack never reuses a stale runner.

## 9. Coverage authority (*v2*)

The engine's `certificationPlan(role, declaration, opts)` (`scenarios.ts:1216`; the report calls it at `plan.ts:132`)
is the only source of coverage. The generator's S01–S06 checks are internal QA. Each generated flow carries
`fd.scenarioIds` (from a rule → scenario table that Vidit reviews), and hook H4 maps plan flows to generated flows
through them.

**Order:** H4 (report) lands before H3 (session) is enabled. Without H4 the report takes `availableFlows` from the
`flowConfigs` keys (`plan.ts:144–145`) and lists every catalogue flow as missing.

## 10. Investor-app schemes (*v2*)

An investor app declares no schemes. The generator uses the engine's fixtures from `defaultFixtures()`
(`automation-fd-contract/src/fixtures/index.ts:588`), since the mock's engine is created without a `fixtures` option.
The generator's own M-1, M-2, M-R are dropped.

**Only schemes the mock issuer can quote count** (corrected 15 Dec, validation report VR-01). A scheme is bookable
through the mock only if:

- it belongs to the home issuer, which the engine re-homes to the workbench identity (`engine/kit.ts:70–81`;
  `homeIssuer: "fd.examplebank.in"`, `fixtures/index.ts:497`); and
- it has a rate card and price points, because quotes are priced only from those (`engine/pricing.ts:60–80`; otherwise
  "no … rate").

At the baseline that is **one scheme: `SCH-EXBANK-REGULAR-001`** (`vkycSequencing: AFTER_FUNDING`). `SCH-EXFIN-PUBLIC-002`
(`BEFORE_FUNDING`) belongs to another issuer and has no rate card. It can be read through discovery but not quoted.
So for an investor app under test, video KYC **before** funding and the "nothing optional" case (the old M-2 and M-R)
are **not runnable** until fd-contract adds home-issuer fixtures with rate cards and price points for them (DECISIONS
open #14). Until then the plan lists them as gaps.

## 11. Internal headers and routes (exist — do not change)

`X-Pwb-Internal-Key`, `X-Pwb-Fd-Route`, `-Path-Params`, `-Method`, `-Path`, `-Replay`, `-Scenario`, `-Gate-Error`
(`automation-mock-playground-service/src/fd/constants.ts`); `GET /api-service/fdRoutes?domain&version`
(config-service #943); audit fields `inReplyTo`, `fdReplay`, `durationMs` (recorder #6).

Known gaps (Vidit's track): fd-gate's replay notice carries no internal key (`replay.go:190–200`); fd-gate's mock module
accepts any call when `PWB_INTERNAL_KEY` is unset, logging only a warning (`gate.go:96–97`); fd-gate audits with
`cache_ttl_seconds: 0` (`audit.go:104`), so the recorder applies its environment default.

## 12. Hook points (*v2*: H2 placement changed)

| # | File (Vidit's branch) | Our change |
|---|---|---|
| H1 | `automation-mock-playground-service/src/routes/fdRoutes.ts` | Router-level auth middleware; register `POST /flows` |
| H2 | `automation-mock-playground-service/src/service/cache/config-cache.ts` | In `getMockRunnerConfig`, one `else if (isFdDomain(domain) && isGeneratedFlowId(flowId))` between the `PLAYGROUND-FLOW` branch (88–129, which reads `cache0`) and the `cache1` branch (130+). It reads `FD_FLOW::<h12>::<flowId>` from `cache0` (regenerating from `FD_DECL::<h12>` on a miss), never writes `cache1`, then falls through to his FD URI rewrite (212). **Needs Vidit's agreement (D-2):** v1 put it inside his `isFdDomain` branch, which runs after the DB 1 read |
| H3 | `automation-frontend/backend/src/services/sessionService.ts` | `createSessionService` FD branch |
| H4 | `automation-report-service/src/fd/plan.ts` | `availableFlows` and the plan-flow lookup through `fd.scenarioIds` |
| H5 | `automation-beckn-plugins/fd-transport/transport.go` | Signature-break directive (P6) |

## Change log

| Date | Change |
|---|---|
| 2026-12-15 | **v2 draft** (not signed): §3 step scripts are `to_pwb.py` constants, expects are data; §4 converted UI entries; §5 auth, caps, status codes; §6 DB 0 keys with `FD_SESSION`, `FD_FLOWS::<h12>`, `FD_DECL`; §7 flat declaration; §8 content-addressed ids; §9 engine plan as the coverage authority and H4 before H3; §10 fixture schemes; §12 H2 placement. Baseline §0 |
| 2026-12-15 | **v2 draft, corrections** after the independent validation (https://claude.ai/artifact/Y8X2fZba6n8QqU7z86cbtL): §6 plain string keys `FD_FLOW::<h12>::<flowId>`, `FD_DECL::<h12>`, `FD_SESSION::<sid>` through the existing cache interface, content written before the bind, no `deletePattern` rollback, `cache0`/`cache1` naming (VR-03, VR-04, VR-10); §7 participant `servicingActionsSupported` = union of schemes', `actionGroups` required (VR-02); §8 `~` reserved as separator (VR-07); §10 only `SCH-EXBANK-REGULAR-001` is bookable through the mock (VR-01); §0 report #453 vs fd-contract mismatch (VR-05) |
| 2026-12-15 | v1 draft. Directives moved onto Vidit's existing `fdScenario`; L3 as generated `validate` scripts (superseded by v2 §3). |
