# The flow generator

Turns one participant's **declaration** into the session's test flows. The design was **approved** in the earlier
(archived) plan; it is ported **unchanged in logic** into a new package `@ondc/fd-flowgen` (PR O1), plus a writer
that emits each flow in the runner-config shape `to_pwb.py` writes (PR O2). It replaces Vidit's 13 hand-written
flows once each is reproduced by a rule (parity, D5).

## Where the approved source is

| Path | What |
|---|---|
| `archived/fd-plan/flowgen/index.html` | **The approved tool.** Browser app; its engine (`validate()`, facts, rules, skeleton expansion, checks) is the code to port |
| `archived/fd-plan/pack/capability-map.yaml` | 52 rules (ids R01–R55; R17–R19 never used) |
| `archived/fd-plan/pack/skeletons.yaml` | 55 skeletons: each flow as a chain of blocks, skeletons nest, items may be conditional |
| `archived/fd-plan/pack/blocks/*.yaml` | 81 blocks: spec actions + what must come back (expects, in words today) |
| `archived/fd-plan/pack/rules/declaration/*.ts` | a second copy of the declaration checks (differs from the tool's — see below) |
| `archived/fd-plan/pack/{errors,journey,supported-values}.yaml`, `templates/`, `openapi.yaml` | error mapping, journey order, reserved values, the spec copy (**0.1.2**) |
| `archived/fd-plan/pack/pack.lock` | sha256 of every pack file + `packSha256`; built by `tests/build-pack.js` |
| `archived/fd-plan/tests/` | golden flows (6 declarations, 207 flows), machine checks, random declarations, mutation proof |
| `archived/fd-plan/PLAN.md` | the archived decision log: every rule, check and decision with its reason |
| `archived/fd-swagger/swagger.json` | FD spec 0.1.2 (YAML despite the name) the tool was built on |

Run the existing suites (verified passing 2026-12-15):

```bash
cd archived/fd-plan/tests && npm install            # once
cd .. && node tests/golden.test.js flowgen/index.html            # "Golden flows unchanged."
node tests/tool-checks.test.js flowgen/index.html 5000 7         # machine checks on 5000 random declarations
node tests/tool-engine.test.js flowgen/index.html                # every preset builds, steps resolve
```

These are the **acceptance tests for O1**: the package must produce byte-identical flows for the 6 golden
declarations (on the 0.1.2 pack) before the 0.1.4 re-base starts.

## Inputs, stages, output

```
declaration (flow-shaping fields only) ─┐
spec 0.1.4 + route table ───────────────┼─► 1 facts ─► 2 rules ─► 3 skeletons ─► 4 steps ─► 5 directives+expects ─► 6 checks ─► 7 store
approved pack (map, skeletons, blocks) ─┘   drop       fire on    expand,        route,      fdScenario +             C01–C18,      runner configs
                                            reserved   facts      keep conds     sender,     validate script          S01–S06,      + UI entries
                                            values                               mode                                 coverage      + plan + gaps
```

> **Pending SEAM-CONTRACT v2 (draft, 15 Dec):** stages 5 and 7 below describe v1. In v2 the step `validate` is
> `to_pwb.py`'s constant and expects are data on the UI entry (§3, §4), flows are stored as `FD_FLOW::<h12>::<flowId>` keys in
> the mock's `cache0` (§6), and ids are content-addressed (§8). See [SEAM-CONTRACT.md](SEAM-CONTRACT.md).

- Stages 1–4 and 6: the approved engine, ported as is.
- Stage 5: writes each step's `mock.defaultPayload.fdScenario` (directive table in
  [SEAM-CONTRACT.md §2](SEAM-CONTRACT.md)) and compiles its expect into the step's `validate` script (§3).
- Stage 7: returns runner configs (§1) + UI entries (§4) + plan; the mock stores them (`FD_FLOWS::<sid>`).
- A failing check stops the store; uncovered requirement ids become **gaps** shown to the tester.

What comes from where: action, path, method, sender, mode, callback, version guard, requirement ids and allowed values
from the **spec/route table**; which journeys, their order and each block's steps and expects from the **pack**;
message bodies from the **engine's draft** at run time (never stored in a flow).

## Declaration checks (DV)

Run in `/fd/flows` before generation. Error → `422`, field by field, no flows. Warning → that option is left out of the
flows (and later the certificate).

1. **Registry match** (new in this plan): subscriber id registered, in the declared role, at this URL, with a key.
2. **Shape** (new): each record against its spec schema.
3. **The tool's checks** (port `validate()` from `flowgen/index.html`): role valid; at least one action group, all in
   the spec; booking needs a KYC method and a payment mode; servicing actions only with SERVICING; `slaCommitments`
   well formed; `fieldConstraints` valid; booking issuer has a scheme; `ISSUER_HOSTED` accepted on some scheme;
   scheme ids present and unique; per scheme KYC, payment, payout, maturity lists; `vkycSequencing` set; `vkycWindow`
   published, valid, at most 2 business days; `kycWaiverRule` has an effect and positive limits; existing-customer
   waiver needs `etbCheckSupported`; auto-renew needs `autoRenewalSupported`; scheme `etbCheckSupported` needs it at
   participant level; `PREMATURE_FULL_WITHDRAWAL` needs `prematureWithdrawal.allowed` not false; effective and
   special-offer windows valid; reserved values left out (warning); loan against deposit not relied on (warning).

**Two versions exist in the archive.** The pack copy (`pack/rules/declaration/`) also has rate-card coverage, amount
bounds and webhooks-per-group, and lacks the role/unknown-group/SLA checks. Recommended (open in DECISIONS):
port the tool's set; rate-card and amount checks are not applicable because the form doesn't ask those fields.

## Machine checks (must pass before flows are stored)

Per flow, C01–C18: spec operation; sender = `x-fd-caller`; mode/callback; version guard; enum values real; no reserved
value; error codes in the catalogue with reason and class; refusals end typed; journey order; consent before use;
nominee/declaration before confirm; no change after a terminal state (except cancel after BOOKED → REFUND_PENDING);
REFUND_PENDING reaches a refund outcome; failed payment has no refund; only declared action groups; success flows use
declared KYC/payment only; ETB skips party/KYC/account; issuer-hosted KYC has both legs.

Per declaration, S01–S06: unique ids, every flow has steps/rule/skeleton; every declared KYC method and payment mode
used; every servicing type has a flow; booking webhooks appear; no-nominee tested; every possible refund trigger
appears. Full wording: `archived/fd-plan/PLAN.md` § "Machine checks".

## Re-base from spec 0.1.2 to 0.1.4 (O1, after the golden match)

| Item | Change | Where |
|---|---|---|
| Action names | dotted → underscore (`application.confirm` → `application_confirm`); all 40 block actions exist in 0.1.4 | blocks |
| `nominationSupported` | became the `nomination` object (`maxNominees`, `modesSupported`…) | 4 skeletons (8 conditions), block `nom_refused`, rules R28, R39 |
| `vkycSequencing` | **not new** (corrected 15 Dec): `EITHER` and `NOT_REQUIRED` are both in 0.1.2 already (`archived/fd-swagger/swagger.json:6982–6988`) and in 0.1.4. Skeletons test only `BEFORE_FUNDING` / `AFTER_FUNDING`, so an `EITHER` scheme gets **no video-KYC block** (a gap in the approved generator) and `NOT_REQUIRED` gets none (which matches the engine, `issuer.ts:1394`; the decision is still open, DECISIONS #4). The engine treats `EITHER` as video KYC (`automation-fd-contract/src/engine/issuer.ts:944`) and `NOT_REQUIRED` as not required (`:1394`) | `skeletons.yaml` lines 15, 34 — **decision open** (DECISIONS #4) |
| `ttl` | moved from the envelope to the context | block `ttl_iss`, rule R43 |
| New in 0.1.4 | `PARTIAL_WITHDRAWAL` (R35 needs a block chain), lock-in, deposit insurance | new blocks |
| Unused routes | requests `deposit_accrual_read`, `portfolio_query`, `quote_read`; webhooks `on_grievance_status`, `sla_escalation` | new blocks or documented as gaps |
| DV fields | all still in 0.1.4 (`vkycWindow`, `kycWaiverRule`, `etbCheckSupported`, `autoRenewalSupported`, …) | — |
| Pack lock | rebuild against `fd-protocol/spec/ondc-fd-protocol.yaml` 0.1.4 | `pack.lock` |

New rules from parity with Vidit's flows: **R56** (late snapshot), **R57** (cancel while video KYC pending), **R58**
(answer times). Each needs the same sign-off as the approved rules.

Every re-base change: verify the field in the 0.1.4 spec first (`/fd-spec-check`), and read the golden diff before
approving it (`golden.test.js --update` only after sign-off).

## Investor app under test

An investor app declares no schemes, so the mock issuer offers three: **M-1** (video KYC after funding, nomination,
auto-renew, KYC waiver, field limit), **M-2** (video KYC before funding), **M-R** (one KYC method, one payment mode,
nothing optional). Rules then run on them exactly as on an issuer's schemes.

## Parity table (D5)

| Vidit's flow | Under test | Reproduced by |
|---|---|---|
| fd_booking | both | R20 (variants), R02, R39 |
| fd_quote_expired | investor app | R03 |
| fd_document_rejected | investor app | R41 |
| fd_vkyc_window_lapsed | investor app | R22 |
| fd_redelivered_booking | investor app | R47 (REDELIVER) |
| fd_consent_withdrawn | both | R08 |
| fd_cancelled_after_funding | both | R26; cancel-while-video-KYC-pending is new R57 |
| fd_out_of_order | investor app | new R56 |
| fd_replayed_request | issuer | R07, R47 |
| fd_stale_version | issuer | R10 |
| fd_replaced_quote_digest | issuer | R44 |
| fd_party_conflict | issuer | R45 |
| fd_answer_times | issuer | R12; per-action answer times new R58 |

Parity passes when each generated flow passes and fails on the same fd-harness runs as Vidit's.
