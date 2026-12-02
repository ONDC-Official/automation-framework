# FD workbench: architecture, how it works, how to proceed

_2 Dec 2026, branch `devyansh-fd-poc`. The modular refactor is local and not committed yet. It
changed structure only: every HTTP path, status, body, Redis key and message is the same as before._

## 1. In one paragraph

FD (`ONDC:FIS14:FD`, spec 0.1.4-draft) is tested on the website exactly like a Beckn domain: the
same Scenario Testing form, the same `/flow-testing` screen, the same reports. FD is REST (GETs,
SYNC answers, callbacks and webhooks), not Beckn, so **only the part that runs a domain is FD's
own**: the **FD workbench** (this folder's `apps/playground`) is FD's mock service and api-service.
The website, login, Redis, config service and automation-db are shared and unchanged. The website
backend has one switch that sends an FD session's calls to the FD workbench.

## 2. The whole system

```mermaid
flowchart LR
  subgraph Website["Website (automation-frontend)"]
    FE["Frontend<br/>Scenario Testing, /flow-testing,<br/>Schema Validation, reports"]
    BE["Backend<br/>FD switch: fdWorkbenchService.ts"]
  end
  subgraph Shared["Shared services (unchanged)"]
    R[("Redis<br/>sessions, apiList,<br/>FD_WORKBENCH_STATE")]
    DB[("automation-db<br/>FD build, payloads, reports")]
    CS["Config service<br/>flows by role"]
  end
  subgraph FDW["FD workbench (fd/apps/playground)"]
    D1["Door 1: protocol<br/>/api-service/ONDC:FIS14:FD/0.1.4/seller | buyer | test"]
    D2["Door 2: control API<br/>/control/workbench/*"]
    CORE["Engine, issuer bank,<br/>investor-app builders, index"]
  end
  P["Participant under test<br/>(or the test participant, :7444)"]
  SPEC["fd/spec<br/>protocol + 13 flows"] -- "fd:build, fd:load" --> DB
  DB --> CS --> BE
  FE --> BE -- "FD session calls + control token" --> D2
  P <-- "signed FD messages" --> D1
  D1 --> CORE
  D2 --> CORE
  CORE --> R
  CORE --> DB
```

| Piece | Owner | What it does for FD |
|---|---|---|
| `fd/spec/` | FD | The protocol (`spec/src/`, bundled into the pinned `ondc-fd-protocol.yaml`), the 13 flows, docs. FD's single source. |
| `npm run fd:build` / `fd:load` | FD | Checks every flow against the route table, writes the build (flows, directives, `x-attributes`, `x-supported-actions`, `x-validations`), loads it into automation-db. |
| Config service | shared | Serves FD's build like any domain's. The backend gives a BAP session the investor-app flows and a BPP session the issuer flows (`fdRoleFlowFilter`). |
| Website backend | shared, one FD file | `fdWorkbenchService.ts`: with `FD_WORKBENCH_URL` set, an FD session's flow, validation and report calls go to the FD workbench with its control token. Without it nothing changes for any domain. |
| FD workbench | FD | Plays the counterparty (issuer, investor app, index), checks every message, keeps flow state, writes reports. |
| Redis | shared | The website's sessions and each transaction's message list; the workbench's own state across restarts. |
| automation-db | shared, unchanged | FD's build, every message's payload, saved reports. |
| Registry | FD's mock for now | Inside the FD workbench (`/registry/v2.0/lookup`). The real Registry, by URL, once it supports FD. |

## 3. Inside the FD workbench

```
apps/playground/src
├── playground.ts          composition root: builds every part once, wires the doors (handles no request)
├── http/
│   ├── protocol.ts        Door 1: seller / buyer / test/<action> / FD paths → fd-edge
│   ├── control.ts         Door 2: one token gate, then routers in order, then 404
│   ├── core.ts            /info, /participants, /actions, /compose, /send, /clock, /exchanges, /events
│   ├── registry.ts        the mock Registry's lookup
│   └── util.ts            json, readJson, tokenMatches, isLoopback
├── registration.ts        ParticipantDirectory: registered participants, reserved workbench ids
├── state.ts               keys, TLS, control token, participants file
├── workbench/             the website's path (the mock service's job)
│   ├── engine.ts          flows/new, proceed, current-status; records and judges each message
│   ├── records.ts         sessions, transactions, flow status, expectations
│   ├── memory.ts          per-transaction maps, idle pruning, snapshot and restore
│   ├── flow-source.ts     flows and directives from FD's build in automation-db
│   ├── mapper.ts          the mock's mapper and pending-step truth table
│   ├── directives.ts      what each flow step does differently (retry, staleVersion, mutate, …)
│   ├── builders/          the investor app's requests, one file per spec action group
│   ├── checks/ + judge.ts L2: the flow's own checks on the participant's messages
│   ├── carry.ts           what the investor-app side remembers through a flow
│   ├── report/            Generate Report, in the report service's layout
│   ├── settings.ts        the session's validation toggles
│   ├── validate.ts + jval.ts   pasted-payload validation (L0 schema, L1 JVAL rules)
│   ├── keeper.ts          state kept in Redis across a restart
│   ├── routes.ts          /control/workbench/* endpoints, FD's domain constants
│   └── counterparty.ts, constants.ts, errors.ts, flow.ts, json.ts, redis.ts
├── tester.ts, tester-ui.*, participant.ts   the test participant (plays the participant under test)
├── cli.ts                 npm run playground / participant / scenarios / demo
└── lab/                   the standalone console, not used by the website
    ├── console.ts, console.html   scenarios, sweep, investor-app pack, judge report, console page
    ├── scenarios.ts, certification.ts, sessions.ts, demo.ts
```

The packages it is built on:

| Package | Job | Structure |
|---|---|---|
| **fd-edge** | Every message in and out: signing, checks, replay, evidence | `edge.ts` `handle()` is eight numbered steps (route → size → signer → message → replay → policy → handler → answer); each step's logic is in `inbound/` (`signer.ts`, `message.ts`, `replay.ts`, `answer.ts`, `rejection.ts`). |
| **fd-simulator** | The workbench's issuer bank and index | `issuer.ts` `IssuerModel` is a facade: the P-1..P-15 notes and an action → handler table. The bank is in `bank/`: `state.ts`, `pricing.ts`, `applications.ts`, `push.ts` (webhooks), `deposits.ts`, `holdings.ts`, `index-desk.ts`. |
| **fd-scenarios** | Sending as the investor app; the certification scenarios | `messenger.ts` (`Messenger` over a narrow `Counterparty`, shared by the website's flows and the scenarios), `kit.ts`, `scenarios.ts`, `sweep.ts`, `runner.ts`. |
| fd-wire | ONDC signing, byte-identical to ONDC's SDK | unchanged |
| fd-engine | Interest, withdrawals, terms digest (reproduces all 134 spec figures) | unchanged |
| fd-routes, fd-schemas, fd-errors, fd-templates | Generated from the pinned spec | unchanged |
| fd-judge, fd-certification | Verdicts and certificates for the standalone console | unchanged |

**The dependency rule** (a test enforces it): the core (`workbench/`, `http/`,
`registration.ts`, `state.ts`, the test participant) never imports `lab/`, `playground.ts` or
`cli.ts`. It imports no value from fd-judge or fd-certification, and takes only the messenger from
fd-scenarios. Only `playground.ts` and `cli.ts` see both sides.

## 4. How it works, journey by journey

### 4.1 Setting up a session

1. On Scenario Testing the user picks **Fixed Deposit (FIS14:FD)**, a role (BAP = investor app
   under test, BPP = issuer under test) and their subscriber URL.
2. The website backend fetches FD's flows from the config service. Its FD switch keeps the
   session's role's flows: 8 investor-app flows for BAP, 8 issuer flows for BPP (13 flows, some
   for both).
3. The session page shows where to send calls: `<base>/ONDC:FIS14:FD/0.1.4/seller` (the
   workbench's issuer) or `/buyer` (its investor app).

### 4.2 Investor app under test (BAP session): the workbench plays the issuer

1. **Start** on `/flow-testing` → backend → `POST /control/workbench/mock/flows/new` → Door 2 → the
   engine. It finds the flow (`FlowSource`) and binds the expectation for the participant's URL
   (`SessionRecords`, Redis `<subscriberUrl>`).
2. The participant sends a request, for example `quote_request`, to `…/seller/quotes` → Door 1 →
   fd-edge. fd-edge checks the size, the signature against the Registry, the body (JSON, schema,
   action and path, version, ttl, recipient, sender), the replay store, and the session's
   validation settings.
3. The Simulator hands it to `IssuerModel`, whose table sends it to `bank/pricing.ts`. The bank
   answers only from what it holds (an unknown object is `FD-PROTOCOL-9111`).
4. fd-edge writes the answer: a SYNC result, or an ACK with the callback sent later.
5. The engine records the message on its flow step (Redis `<txId>::<subscriberUrl>`), saves the
   payload in automation-db and runs the L2 checks (`judge.ts`). The step becomes SUCCESS or ERROR.
6. When the flow reaches an issuer-initiated step (KYC status, payment realised, deposit booked,
   refunds, lifecycle event and so on), `bank/push.ts` sends that webhook through fd-edge (P-14, P-15).
7. The flow screen polls `current-status`; the mapper gives each step's status.

### 4.3 Issuer under test (BPP session): the workbench plays the investor app

1. **Start**, then **Proceed** per step → backend → Door 2 → the engine.
2. The engine reads the step's directive (for example `staleVersion`, `wrongDigest`, `retry`,
   `mutate`) and calls the builder for that action (`builders/<action group>.ts`). The builder
   composes the body from the spec's template and what the flow carries (`carry.ts`).
3. `FlowKit` (a `Messenger`) sends it through fd-edge, which signs it and calls the participant's
   subscriber URL.
4. The participant's answer, callbacks and webhooks come back to `…/buyer/…` → Door 1 → fd-edge
   → recorded and judged. For example, a stale version must be refused with exactly
   `FD-PROTOCOL-0011` carrying the current version.
5. The report adds journey checks across the issuer's messages (application, quote, payment,
   deposit, refund, cancellation, states).

### 4.4 Testing mode (`https://testing`): the workbench against itself

Scenario Testing opens two tabs: an issuer session on the workbench's `seller` and an investor-app
session on its `buyer`. Both list every flow. Start the same flow in both, in either order. The
issuer tab waits until the investor-app tab listens. Then the workbench's investor app and issuer
send each other the flow's messages, and the engine records each message on both sessions under
one transaction. All 13 flows play this way.

### 4.5 Payload validation (Schema Validation page, Protocol Playground)

The page sends a pasted payload → backend switch → `POST …/test/<action>` → Door 1 →
`workbench/validate.ts`. L0 is the action's schema, with every error. L1 is `context.action`,
`context.version` and FD's JVAL rules from the build. A valid payload gets an ACK; otherwise a NACK
listing `<json pointer>: <problem>` per line, which the page highlights.

### 4.6 Reports

Generate Report → backend → `POST /control/workbench/report` → `workbench/report/`. For each
message: L0 + L1 and the step's L2. For each flow: every step done, the continuity checks, and
journey checks for an issuer. It renders in the report service's layout and saves to
automation-db, so View Report reads it back.

### 4.7 Restarts

`keeper.ts` snapshots the issuer's holdings, the engine's per-transaction memory and fd-edge's
replay store to Redis `FD_WORKBENCH_STATE::<issuer id>` (30 days, renewed on each write) and
restores them at start. A running flow, or a deposit read weeks after booking, survives a restart.

## 5. What is checked

| Level | What | Where |
|---|---|---|
| L0 | Schema, every message both ways | fd-edge `inbound/message.ts` |
| L1 | Signature, envelope, context, ids, time window, FD's protocol rules (JVAL, live when protocol validations are on) | fd-edge `inbound/`, fd-wire, `workbench/settings.ts` |
| L2 | The flow's own checks: the expected refusal code, no refusal of a correct request, the 0011 version and 0012 field, the state a webhook names, the terms hash, replays | `workbench/checks/` run by `judge.ts` |
| Journey | Across an issuer's messages: application, quote, payment, deposit, refund, cancellation, states | `workbench/report/journey/` |

The session's toggles apply as on the Beckn workbench: header validation off skips the
signature; protocol validations run FD's L1 rules; time validations refuse an older request; and
stop after first NACK refuses with `FD-PROTOCOL-9112`.

## 6. Run it locally

```bash
cd fd && npm ci
FD_DB_KEY=<automation-db key> npm run fd:load                                # FD's build into automation-db
FD_WORKBENCH_REDIS=redis://localhost:6379/0 FD_WORKBENCH_DB=http://localhost:5001 \
FD_WORKBENCH_DB_KEY=<automation-db key> npm run playground                   # workbench, https://localhost:7443
CONFIG_SERVICE=http://localhost:5556 npm run participant                      # test participant, :7444, page :7445
# automation-frontend/backend .env: FD_WORKBENCH_URL=https://localhost:7443
#   FD_CONTROL_TOKEN=<fd/.playground/control-token>  FD_WORKBENCH_INSECURE_TLS=true ; then npm run dev
# automation-frontend/frontend: npm run dev -- --port 5173
```

Checks: `npm run verify` (typecheck, spec check, generated files, all tests) and
`npm run playground:demo` (23 end-to-end checks).

## 7. Change it

[DEVELOPING.md](../DEVELOPING.md) has the recipes. The short version:

| To change | Edit |
|---|---|
| The protocol | `spec/src/`, then `npm run spec:bundle`, `npm run generate` |
| A flow | `spec/flows/FIXED DEPOSIT/<flowId>.yaml`, then `fd:build`, `fd:load` |
| How the investor app sends an action | `workbench/builders/<group>.ts` |
| How the issuer answers | one line in `IssuerModel`'s table and a method in `bank/<concern>.ts` |
| An issuer webhook | `bank/push.ts` |
| An L2 check | a file in `workbench/checks/`, listed in `checks/index.ts` |
| A control endpoint | a router added to the list in `playground.ts` (not `http/control.ts`) |
| An inbound check | its step's file in fd-edge `inbound/` |

## 8. How we know nothing broke

- **Golden snapshots** (`apps/playground/test/fixtures/golden/`, 16 files): every build flow in
  each role, its steps and the signature of every message, recorded before the refactor. Each run
  must match exactly. `FD_GOLDEN_WRITE=1` rewrites them; use it only for a deliberate behaviour change.
- `npm run verify`: 866 of 866 pass.
- On a live server, both doors behave as before: public `/info`, 401 without a token, reserved ids
  protected, Registry lookup, console page, 404s, a scenario run. The demo passes 23 of 23.
- `git status`: changes only under `fd/`.

| File | Before | After |
|---|---|---|
| fd-simulator `issuer.ts` | 1758 lines | 192, the rest in `bank/` |
| fd-scenarios `runner.ts` | 969 | 92, the rest in `kit.ts`, `scenarios.ts`, `sweep.ts`, `messenger.ts` |
| workbench `engine.ts` | 678 | 484, the rest in `memory.ts`, `records.ts`, `flow-source.ts` |
| fd-edge `edge.ts` | 601 | 450, the rest in `inbound/` |
| `playground.ts` | 547 | 275, the rest in `http/`, `registration.ts`, `lab/console.ts` |

## 9. How to proceed

**Now (needs the owner):**

1. **Review the refactor.** The diff is entirely under `fd/`. The new modules are listed in §3.
2. **Commit it** to `devyansh-fd-poc` as devyansh-ONDC, with no co-author line: one commit,
   `refactor(fd): modular FD workbench, no behaviour change`, with this document and the golden
   snapshots. Then re-pin the code links in `docs/FD_WORKBENCH_GUIDE.md` to that commit (they point
   at 44a6300, the old layout).

**Next in the phase 9 plan:**

3. **Checkpoint 3, item 4:** the Protocol Playground design for FD, for the owner's approval.
4. **Checkpoint 4:** docs (README, spec guide, HLD and architecture pages) and a full local test
   with a browser click-through of every flow, in both roles and in testing mode.

**Decisions open with the owner:**

5. The deployment route `/api-service/ONDC:FIS14:FD/0.1.4/*` → FD workbench (locally another
   setup's container sits behind it).
6. Whether to show an L2 failure's reason on the website itself (needs a NACK with a new
   workbench code).
7. Hosted stores for certification (Redis or Mongo; ADR 0001).
8. The stray `automation-frontend/frontend/vite.config.ts` change, which isn't from this work.

**With the FD working group** (nothing changed in the spec): the 38 workbench error codes,
gateway mode (asynchronous discovery, R-1), a short `expires` on GET signatures, P-13 (re-quote
without a version bump), webhook delivery paths not being in the YAML.

**Later:** 0.1.5-draft (entity classes, NRI, HUF) once merged upstream; phase 10, gateway mode
for preprod and prod.
