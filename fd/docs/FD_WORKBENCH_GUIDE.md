# FD Workbench Guide

> **FD only.** Everything in this document is the fixed-deposit protocol (`ONDC:FIS14:FD`, 0.1.4-draft) on the FD workbench. Other ONDC domains keep their own services and are not affected by any of it.

This is the one document that explains the FD workbench end to end: what each component is, how it handles each request, how the 13 test scenarios are powered, how messages are checked, where state lives, and how the workbench depends on the protocol. Every code reference links to the exact line on GitHub.

Code is pinned to [automation-framework `44a6300`](https://github.com/ONDC-Official/automation-framework/tree/44a6300c415bac84b468e7a98376fbf79d3fe402/fd) and [automation-frontend `cd48cf34`](https://github.com/ONDC-Official/automation-frontend/tree/cd48cf349997143ec673b11905c7891d0571f509/backend), branch `devyansh-fd-poc` in both (2 Dec 2026), so line numbers stay correct as the branch moves. Links marked *(frontend)* are in automation-frontend.

## Contents

- [1. The FD workbench in one page](#1-the-fd-workbench-in-one-page)
- [2. Every component](#2-every-component)
- [3. How a request travels (8 journeys)](#3-how-a-request-travels-8-journeys)
- [4. How the test scenarios are powered](#4-how-the-test-scenarios-are-powered)
- [5. How messages are checked](#5-how-messages-are-checked)
- [6. Where the state lives](#6-where-the-state-lives)
- [7. Dependency on the protocol](#7-dependency-on-the-protocol)
- [8. Commands](#8-commands)
- [9. Known limits and open questions](#9-known-limits-and-open-questions)

## 1. The FD workbench in one page

The FD workbench lets a participant test a fixed-deposit **investor app** or **issuer (bank)** on the same website used for every ONDC domain: Scenario Testing, the flow screen with Start and Proceed, reports, and the Protocol Playground. FD is REST, not Beckn (GETs, SYNC answers, ASYNC callbacks and webhooks), so only the parts that *run* a domain are FD's own: the FD workbench does the jobs a Beckn domain's **api-service** and **mock service** do. The website, login, Redis, config service and automation-db are shared and unchanged.

In a test, the workbench plays **the other side**: the investor app when your bank is tested, the bank when your app is tested. In **testing mode** (`https://testing`) it plays both sides against itself in two browser tabs.

Requests reach it through **two doors**:

```text
Participants: your investor app or bank, or the workbench's own halves in testing mode
  │  Door 1: protocol messages
  │    /api-service/ONDC:FIS14:FD/0.1.4/seller/…          → the workbench bank (issuer)
  │    /api-service/ONDC:FIS14:FD/0.1.4/buyer/…           → the workbench investor app
  │    /api-service/ONDC:FIS14:FD/0.1.4/test/<action>     → the validator
  ▼
┌──────────────── FD workbench · fd/apps/playground (one Node process) ────────────────┐
│ playground.ts route()  Door 1 → fd-edge or the validator · Door 2 → the engine        │
│ fd-edge                checks every message in; signs and sends every message out     │
│ Session policy         the website session's validation settings, FD's L1 rules       │
│ Issuer model           the bank (and the index): answers only from what it holds      │
│ Builders               the investor app's requests; the bank's webhooks               │
│ Engine + mapper        the mock service's and api-service's jobs                      │
│ Judge + checks         L2: did the participant do what the flow expected?             │
│ Validator · Report     pasted payloads · Generate Report                              │
│ Keeper                 snapshot to Redis, so a restart loses nothing                  │
└───────────────────────────────────────────────────────────────────────────────────────┘
  ▲
  │  Door 2: the website's calls (header x-fd-control-token)
  │    /control/workbench/mock/flows/new · proceed · current-status
  │    /control/workbench/report
Website + its backend (Scenario Testing, flow screen, reports, Protocol Playground)

Shared and unchanged: Redis · automation-db · config service · Registry (the workbench's mock lookup)
```

## 2. Every component

Grouped from the outside in: the website, the shared services, the FD workbench process, the libraries it is built from, and the tools that build FD's spec.

### 2.1 Website (automation-frontend)

#### Website frontend

**Where:** `automation-frontend/frontend`

The same screens as every domain. FD adds its label in Scenario Testing and an FD folder in the Protocol Playground.

How it handles requests:

- Scenario Testing lists FD because its build is in automation-db; the page only adds the label *Fixed Deposit (FIS14:FD)*.
- Typing `https://testing` opens two tabs: a seller session on `…/seller` (tests the workbench bank) and a buyer session on `…/buyer` (tests the workbench investor app).
- The flow screen polls `flows/current-status` and draws each step.
- The Protocol Playground for FD is an editor and validator: it loads one of FD's 13 flows with each step's spec example; L1 Validation sends the payload to the FD workbench.

**Code:** [scenario/constants.ts:42 FD label](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/frontend/src/pages/scenario/constants.ts#L42) *(frontend)* · [scenario/index.tsx:165 testing mode](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/frontend/src/pages/scenario/index.tsx#L165) *(frontend)* · [protocol-playground/fd/](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/frontend/src/pages/protocol-playground/fd/fd-playground.ts#L1) *(frontend)*

#### Website backend switch

**Where:** `automation-frontend/backend/src/services/fdWorkbenchService.ts` + small hooks

The only routing change in the website: an FD session's calls go to the FD workbench instead of the mock service, api-service or report service.

How it handles requests:

- `buildMockBaseURL` sends flows/new, proceed and current-status to `/control/workbench/mock/*` (`fdMockUrl`).
- The axios interceptor sends the FD workbench's control token, never the services' API key.
- `fdRoleFlowFilter` gives a session only its role's flows (tags `INVESTOR-UNDER-TEST` / `ISSUER-UNDER-TEST`); a testing-mode session gets every flow.
- `validatePayload` sends an FD payload to the workbench's `test/<action>` (`fdApiServiceUrl`); `generateReport` sends to `/control/workbench/report` (`fdReportUrl`).

**Code:** [fdWorkbenchService.ts](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/services/fdWorkbenchService.ts) *(frontend)* · [utils/index.ts:6 buildMockBaseURL()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/utils/index.ts#L6) *(frontend)* · [utils/axios.ts:40 control token](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/utils/axios.ts#L40) *(frontend)* · [sessionService.ts:66 role filter](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/services/sessionService.ts#L66) *(frontend)* · [flowController.ts:137 validatePayload()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/controllers/flowController.ts#L137) *(frontend)* · [flowController.ts:30 generateReport()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/controllers/flowController.ts#L30) *(frontend)*


### 2.2 Shared services (unchanged)

#### Config service

**Where:** `automation-config-service`

Serves FD's flows (`/ui/flow`) and the domain list (`/ui/senario`) from FD's build in automation-db, exactly as for any domain.

**Code:** no FD code

#### Redis

**Where:** shared cache

Holds each session, each transaction's message list (apiList), expectations and flow status: the same records the Beckn services keep. The FD workbench adds one snapshot of its own (see 6).

**Code:** [workbench/redis.ts (the FD workbench's small client)](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/redis.ts#L11)

#### automation-db

**Where:** `automation-db`

Holds FD's build (flows with their directives, attributes, L1 rules), every flow message's payload, and saved reports.

**Code:** no FD code


### 2.3 The FD workbench process (`fd/apps/playground`)

#### Playground server

**Where:** `fd/apps/playground/src/playground.ts`

The HTTP process. It owns both doors, the Registry lookup, the control API and the console.

How it handles requests:

- Door 1: `/api-service/ONDC:FIS14:FD/0.1.4/seller|buyer/…` goes to fd-edge as the issuer or investor app; `…/test/<action>` goes to the validator.
- Door 2: `/control/*` requires the control token; `/control/workbench/*` goes to the workbench routes.
- `/registry/v2.0/lookup` answers key lookups from the workbench's Registry.
- At start it builds fd-edge, the issuer model, the engine, the session policy and the keeper, and restores the keeper's snapshot.

**Code:** [playground.ts:273 route()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/playground.ts#L273) · [playground.ts:333 control()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/playground.ts#L333) · [playground.ts:185 session policy](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/playground.ts#L185) · [playground.ts:258 engine](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/playground.ts#L258) · [playground.ts:261 keeper](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/playground.ts#L261) · [routes.ts:26 API_BASE](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/routes.ts#L26)

#### Workbench routes

**Where:** `fd/apps/playground/src/workbench/routes.ts`

Door 2's answers, in the mock service's and report service's shapes.

How it handles requests:

- `POST mock/flows/new`, `POST mock/flows/proceed`, `GET mock/flows/current-status` → the engine.
- `POST report?sessionId=&user_id=` → the report.
- A refusal is HTTP 200 with a NACK (error 31001); a missing session or transaction is HTTP 500, as the mock service answers.

**Code:** [routes.ts:31 workbenchRoute()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/routes.ts#L31)

#### Engine

**Where:** `fd/apps/playground/src/workbench/engine.ts`

Does for FD what a Beckn domain's api-service and mock service do, over the shared Redis and automation-db.

How it handles requests:

- **Recording (api-service's job):** every exchange fd-edge records reaches `onExchange`; it finds the session, binds a flow's first participant message to its waiting expectation, appends the message to the transaction's apiList, stores the payload in automation-db, runs the judge, and sets flow status back to AVAILABLE once the workbench's own message is answered.
- **Flows (mock service's job):** `newFlow`, `proceed`, `currentStatus`. `actOn` rebuilds the flow map, finds the next step and either sends it (the workbench's step) or records an expectation and listens (the participant's step).
- **Sending:** `dispatch` sends the workbench's step through the builders (as investor app) or the issuer model's `push` (as bank).
- **Testing mode:** `ownParticipant` treats `…/seller` and `…/buyer` as the workbench's own halves; each message is recorded on both sessions under one transaction; the seller tab waits until the buyer tab listens.

**Code:** [engine.ts:359 onExchange()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L359) · [engine.ts:445 store()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L445) · [engine.ts:528 newFlow()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L528) · [engine.ts:546 proceed()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L546) · [engine.ts:567 actOn()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L567) · [engine.ts:651 dispatch()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L651) · [engine.ts:268 ownParticipant()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L268)

#### Mapper

**Where:** `fd/apps/playground/src/workbench/mapper.ts`

The mock service's flow map and pending-step truth table, recomputed from the apiList on every read.

How it handles requests:

- One FD difference: a step is SUCCESS for an ACK *or* for a SYNC answer without an `error` (FD's SYNC answers carry no ACK).

**Code:** [mapper.ts:132 buildFlowMap()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/mapper.ts#L132) · [mapper.ts:78 checkAnswer()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/mapper.ts#L78) · [mapper.ts:162 nextStep()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/mapper.ts#L162)

#### Directives

**Where:** `fd/apps/playground/src/workbench/directives.ts`

The whole vocabulary of a flow's twists (see 4): its type, how each is read, which action it may be played on, and what the bank sets up for it.

How it handles requests:

- Directives are read from FD's build in automation-db (`mock.defaultPayload.fdScenario` per step) and joined to the session's flows by flow and step id.
- `setUpBefore`: a callback that must carry `FD-PRODUCT-0007` makes the bank expire the quote first.
- `issuerScript`: `staleSnapshot` makes the bank hold the KYC callback 3 s.
- `applyMutations`: `mutate` edits a message before it is signed.

**Code:** [directives.ts:23 FdScenario](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/directives.ts#L23) · [directives.ts:87 loadDirectives()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/directives.ts#L87) · [directives.ts:134 setUpBefore()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/directives.ts#L134) · [directives.ts:185 applyMutations()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/directives.ts#L185)

#### Builders

**Where:** `fd/apps/playground/src/workbench/builders/`

The workbench as investor app (one builder per action, one file per spec action group), and the bank's webhooks.

How it handles requests:

- `discovery.ts`, `booking.ts`, `servicing.ts`, `documents.ts`, `grievance.ts`: each builder fills its request from what the flow carries (quote, application and version, consents, deposit) and applies the step's directive.
- `issuer.ts`: for a webhook the flow names, the issuer model's `push()` builds it and it is sent.
- `retry` is played once for every action (the same message again), so no builder handles it.
- A test fails if any action the spec has the investor app send has no builder.

**Code:** [builders/index.ts:43 sendInvestorStep()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/builders/index.ts#L43) · [builders/issuer.ts:21 sendIssuerStep()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/builders/issuer.ts#L21) · [builders/booking.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/builders/booking.ts) · [carry.ts:62 FlowKit](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/carry.ts#L62) · [carry.ts:43 learn()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/carry.ts#L43)

#### Judge and checks (L2)

**Where:** `fd/apps/playground/src/workbench/judge.ts`, `fd/apps/playground/src/workbench/checks/`

After the protocol checks, asks what *this flow* expected of the participant's message.

How it handles requests:

- `judge` finds the step a message completes and which message it is (request, answer, ack, callback).
- Checks run in order: `replay` (a repeat gets the original answer), `refusals` (expected refusals with exactly their code; 0011 carries the current version, 0012 the field path; a correct request must not be refused), `states` (a webhook states the state its step names), `declared` (the step's own `expect` lines), `terms` (quotes and their digests match, always).
- Any finding makes the step ERROR on the flow screen; an expected refusal makes it SUCCESS.

**Code:** [judge.ts:32 judge()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/judge.ts#L32) · [checks/index.ts:23 CHECKS](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/checks/index.ts#L23) · [checks/refusals.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/checks/refusals.ts#L19) · [checks/terms.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/checks/terms.ts#L11)

#### Session policy and JVAL

**Where:** `fd/apps/playground/src/workbench/settings.ts`, `fd/apps/playground/src/workbench/jval.ts`

Applies the website session's validation settings to that session's messages, as the Beckn api-service does.

How it handles requests:

- Header Validation off: the signature is not checked.
- Protocol Validations on: FD's L1 rules (JVAL, from the build) run on each incoming message; the first broken rule is a NACK.
- Time Validations on: a request older than its transaction's latest is a NACK (requests only; callbacks may arrive out of order).
- Stop After First NACK on: once a step failed, later messages are NACK'd with `FD-PROTOCOL-9112`; an expected refusal is not a failure.

**Code:** [settings.ts:50 sessionPolicy()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/settings.ts#L50) · [jval.ts:64 runTests()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/jval.ts#L64) · [jval.ts:88 evaluate()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/jval.ts#L88)

#### Validator

**Where:** `fd/apps/playground/src/workbench/validate.ts`

Answers the website's `test/<action>` for FD (Schema Validation page and Protocol Playground).

How it handles requests:

- L0: the action's request schema, every error listed.
- L1: the action's JVAL rules from FD's build, including the context naming FD's domain, version and action.
- Answer: an ACK, or a NACK whose message lists one `<json pointer>: <problem>` per line.

**Code:** [validate.ts:70 validatePayload()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/validate.ts#L70) · [validate.ts:27 schemaLines()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/validate.ts#L27) · [validate.ts:47 ruleSource()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/validate.ts#L47)

#### Report

**Where:** `fd/apps/playground/src/workbench/report/`

Generate Report for FD, in the report service's format and wording, saved where View Report reads it.

How it handles requests:

- Per message: L0 schema, L1 rules, and the L2 result recorded live.
- Per flow: the flow sequence, continuity (timestamp, bap and bpp identity stable), and journey checks (application, quote, payment, deposit, refund, cancellation, state, action, consent).
- Rendered with the report service's HTML layout; saved to automation-db as `report/PW_<sessionId>`.

**Code:** [report/index.ts:65 generateReport()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/report/index.ts#L65) · [report/continuity.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/report/continuity.ts) · [report/journey/](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/report/journey/index.ts) · [report/html.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/report/html.ts)

#### Keeper

**Where:** `fd/apps/playground/src/workbench/keeper.ts`

Keeps running flows alive across a restart.

How it handles requests:

- Shortly after each recorded message (batched) and on close, snapshots the bank's holdings, the engine's per-transaction memory and fd-edge's replay store to Redis `FD_WORKBENCH_STATE::<issuer id>` (30-day expiry, renewed on write).
- Restores all three at start.

**Code:** [keeper.ts:40 restore()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/keeper.ts#L40) · [keeper.ts:60 save()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/keeper.ts#L60) · [engine.ts:130 snapshot()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L130) · [edge.ts:127 replaySnapshot()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L127)

#### Test participant

**Where:** `fd/apps/playground/src/tester.ts`, `fd/apps/playground/src/participant.ts`

A pretend participant for trying the workbench without an FD app: a second playground with its own ids and keys that plays the participant under test from the same build's flows.

How it handles requests:

- As investor app it sends the flow's investor-app steps; as bank it answers and sends the webhooks the flow names.
- `npm run participant` (page on :7445); a flow written for the other role is refused.

**Code:** [tester.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/tester.ts) · [participant.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/participant.ts)

#### Standalone playground features

**Where:** `fd/apps/playground/src/certification.ts`, `sessions.ts`, `scenarios.ts`, `demo.ts`

Used outside the website: certification runs and certificates, the console's sessions, the 60-scenario runner, the 23-check demo.

**Code:** [certification.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/certification.ts) · [scenarios.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/scenarios.ts) · [demo.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/demo.ts)


### 2.4 Libraries (`fd/packages`)

#### fd-edge

**Where:** `fd/packages/fd-edge/`

Every FD message in and out. The workbench's front door and post room.

How it handles requests:

- **In** (`handle`): route → size (8 MiB) → signature (key from the Registry) → JSON → schema → context.action ↔ path → version → timestamp + ttl → recipient and sender → replay → session policy → handler → its own answer checked against the schema. Every refusal is HTTP 200 with a NACK and a catalogued code (see 5).
- Concurrent duplicates wait for the first answer; the replay store keeps answers until ttl and clock skew pass.
- **Out** (`send`): builds the context, checks the body against the schema (unless a deliberate fault), signs it, sends it over HTTPS, judges the answer.
- Records every exchange as evidence (`Evidence`); personal data is masked in files.
- Registry: `MemoryRegistry` (the workbench's own) and `HttpRegistry` (another Registry by URL).

**Code:** [edge.ts:165 handle()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L165) · [edge.ts:465 send()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L465) · [edge.ts:437 nack()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L437) · [evidence.ts:60 record()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/evidence.ts#L60) · [registry.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/registry.ts#L10)

#### fd-wire

**Where:** `fd/packages/fd-wire/`

ONDC transport: signing and message time, byte-identical to ONDC's official SDK (`ondc-crypto-sdk-nodejs` 2.1.1 vectors).

How it handles requests:

- BLAKE2b-512 digest of the body; signing string `(created)`, `(expires)`, `digest: BLAKE-512=…`; Ed25519; the `Authorization` header.
- Message validity: `timestamp` + `ttl`, with 30 s skew.

**Code:** [auth.ts:29 authorizationHeader()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-wire/src/auth.ts#L29) · [auth.ts:111 verifyAuthorization()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-wire/src/auth.ts#L111) · [crypto.ts:72 bodyDigest()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-wire/src/crypto.ts#L72) · [time.ts:52 messageValidity()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-wire/src/time.ts#L52)

#### fd-simulator

**Where:** `fd/packages/fd-simulator/`

The workbench's bank (`IssuerModel`) and the test clock. *(The package description still says it answers from templates; it answers through the issuer model.)*

How it handles requests:

- `Simulator.handle` hands every issuer and index message to `IssuerModel.handle`.
- The bank answers only from what it holds: prices and seals quotes (`quote`), keeps the application ledger with its version guard (`create`, `guarded`), books deposits after payment, previews withdrawals, handles refunds, consents, servicing, documents and grievances, and serves discovery as the index.
- An object it does not hold → `FD-PROTOCOL-9111`; another app's object → `FD-PARTICIPANT-9102`.
- `push` builds the webhooks a flow names; `expireQuote` sets up scenario 6.
- `TestClock` moves the bank's business time only (fd-edge stays on real time).

**Code:** [issuer.ts:1612 handle()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-simulator/src/issuer.ts#L1612) · [issuer.ts:336 quote()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-simulator/src/issuer.ts#L336) · [issuer.ts:429 create()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-simulator/src/issuer.ts#L429) · [issuer.ts:486 guarded()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-simulator/src/issuer.ts#L486) · [issuer.ts:756 push()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-simulator/src/issuer.ts#L756) · [issuer.ts:1517 index()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-simulator/src/issuer.ts#L1517) · [clock.ts TestClock](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-simulator/src/clock.ts#L10)

#### fd-engine

**Where:** `fd/packages/fd-engine/`

The money maths, computed exactly (BigInt rationals) from the spec's rules; reproduces all 134 reference figures to the paisa.

How it handles requests:

- Interest: periods, the four day counts, cumulative and non-cumulative, effective yield.
- Withdrawals: bands, rate applied, penalty, net payable, the remainder.
- `termsDigest`: RFC 8785 JCS + BLAKE2b-512 over the quote's listed members (the quote's seal).

**Code:** [interest.ts:101 accrue()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-engine/src/interest.ts#L101) · [withdrawal.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-engine/src/withdrawal.ts) · [digest.ts:51 termsDigest()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-engine/src/digest.ts#L51)

#### fd-spec

**Where:** `fd/packages/fd-spec/`

Loads the pinned spec, refuses a file whose SHA-256 is not the pin, resolves `$ref`s and lists every action.

**Code:** [load.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-spec/src/load.ts) · [inventory.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-spec/src/inventory.ts)

#### fd-routes (generated)

**Where:** `fd/packages/fd-routes/`

The route table generated from the spec: every action's path, method, mode, sender, receiver and callback; with its hash check and the path matcher.

**Code:** [match.ts:50 match()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-routes/src/match.ts#L50) · [index.ts:30 loadRouteTable()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-routes/src/index.ts#L30)

#### fd-schemas (generated)

**Where:** `fd/packages/fd-schemas/`

The schema bundle generated from the spec and the validator every L0 check uses.

**Code:** [index.ts:45 FdValidator](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-schemas/src/index.ts#L45)

#### fd-errors (generated)

**Where:** `fd/packages/fd-errors/`

The error catalogue: the spec's codes plus the workbench's own (`spec/supplements/error-codes.yaml`), looked up by code or by reason and class.

**Code:** [index.ts:38 ErrorCodes](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-errors/src/index.ts#L38)

#### fd-templates (generated)

**Where:** `fd/packages/fd-templates/`

A schema-valid example body for every action, from the spec's worked examples; builders start from them.

**Code:** [index.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-templates/src/index.ts)

#### fd-scenarios

**Where:** `fd/packages/fd-scenarios/`

The 60 certification scenarios (catalogue, deliberate faults, runner) and the investor-app conformance pack. Its `Kit` is what the workbench's builders extend.

**Code:** [runner.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-scenarios/src/runner.ts) · [catalogue.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-scenarios/src/catalogue.ts) · [investor-app.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-scenarios/src/investor-app.ts)

#### fd-judge

**Where:** `fd/packages/fd-judge/`

The standalone judge: a verdict on a participant from the evidence, an HTML/JSON report, and personal-data masking. (Website reports use the workbench's `report/`.)

**Code:** [judge.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-judge/src/judge.ts) · [mask.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-judge/src/mask.ts)

#### fd-certification

**Where:** `fd/packages/fd-certification/`

Certification: the plan from a participant's capability declaration, runs, a VALID or REFUSED decision signed by the Network Admin key, verification, lapse, waivers, appeals, go-live.

**Code:** [certify.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-certification/src/certify.ts) · [plan.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-certification/src/plan.ts)


### 2.5 Independent harness (`fd/apps/harness`)

An investor app built **only from the spec**, sharing no code with the workbench (a test enforces it). It derives routes, schemas, interest, the digest member list and error codes from the spec itself and checks signing against ONDC's SDK vectors, so it can show the workbench agrees with the spec, not just with itself. `npm run harness`.

**Code:** [journey.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/harness/src/journey.ts) · [spec.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/harness/src/spec.ts) · [cli.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/harness/src/cli.ts)

### 2.6 The spec and the tools that build it

#### fd/spec

**Where:** `fd/spec/`

FD's source, kept in `fd/` (never in automation-specifications).

How it handles requests:

- `src/`: the protocol, edited here; bundled into `ondc-fd-protocol.yaml` (0.1.4-draft), pinned by `ondc-fd-protocol.yaml.sha256`.
- `flows/FIXED DEPOSIT/`: the 13 test scripts (see 4).
- `validations/`, `attributes/`, `actions/`: generated by `fd:describe`.
- `supplements/error-codes.yaml`: codes the spec does not allocate (workbench codes), pinned to the spec's hash.

**Code:** [ondc-fd-protocol.yaml](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/spec/ondc-fd-protocol.yaml) · [flows/FIXED DEPOSIT/](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/spec/flows/FIXED%20DEPOSIT/fd_booking.yaml) · [supplements/error-codes.yaml](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/spec/supplements/error-codes.yaml)

| Tool | Command | What it does |
|---|---|---|
| spec-bundle | `npm run spec:bundle` | Bundles `spec/src/` into the pinned `ondc-fd-protocol.yaml`. [bundle.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/tools/spec-bundle/src/bundle.ts) |
| spec-check | `npm run spec:check` | Checks the spec's internal consistency (every rule has a mutation test); generation refuses while it has errors. [check.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/tools/spec-check/src/check.ts) |
| generate | `npm run generate` | Writes the route table, schema bundle, error catalogue, templates and traceability matrix from the spec. [generate.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/tools/generate/src/generate.ts) |
| fd-build: describe | `npm run fd:describe` | Generates attributes, the action graph and the L1 JVAL rules. [describe.ts:266 validationTests()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/tools/fd-build/src/describe.ts#L266) |
| fd-build: build / load | `npm run fd:build` · `fd:load` | Checks every flow against the route table, writes the domain build every domain has (each step's directive in `mock.defaultPayload.fdScenario`), loads it into automation-db. [build.ts:165 buildFd()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/tools/fd-build/src/build.ts#L165) |
| trace | `npm run trace:ci` | Traceability coverage from test evidence; CI fails below the committed floor. [cli.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/tools/trace/src/cli.ts) |
| vectors · upstream-import | — | Signing vectors from ONDC's SDK; the fd-protocol corpus used for cross-checks. [tools/vectors](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/tools/vectors) |

## 3. How a request travels (8 journeys)

Each journey is one hop per step: who handles it, what it does, and the code.

### 3.1 A participant's message arrives

*Door 1 · every protocol message.* An investor app sends quote_request to the workbench issuer (or an issuer sends a callback to the workbench investor app). The same path serves both roles and testing mode.

1. **Playground router** (route()): Matches /api-service/ONDC:FIS14:FD/0.1.4/seller or /buyer, maps seller to the issuer and buyer to the investor app, and hands the request to fd-edge with that role's path.
   - Code: [playground.ts:276 route()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/playground.ts#L276) · [routes.ts:26 API_BASE, API_SEGMENT](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/routes.ts#L26)
2. **fd-edge** (handle()): Reads the body (refusing over 8 MiB) and finds the route for the method and path.
   - Code: [edge.ts:165 handle()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L165) · [edge.ts:214 MESSAGE_TOO_LARGE](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L214) · [match.ts:50 match()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-routes/src/match.ts#L50)
3. **fd-edge + fd-wire** (signature): Parses the Authorization header, looks up the signer's key in the Registry and verifies the BLAKE2b-512 digest and Ed25519 signature. Skipped when the session turns Header Validation off.
   - Code: [edge.ts:241 signature step](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L241) · [settings.ts:52 checkSignature()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/settings.ts#L52) · [auth.ts:111 verifyAuthorization()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-wire/src/auth.ts#L111)
4. **fd-edge + fd-schemas** (JSON and schema (L0)): The body must be a JSON object and valid against the action's request schema; the first error is returned with its fieldPath.
   - Code: [edge.ts:278 BODY_NOT_JSON](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L278) · [edge.ts:283 SCHEMA_VIOLATION](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L283) · [fd-schemas FdValidator](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-schemas/src/index.ts#L45)
5. **fd-edge** (context): context.action must be the path's, the version 0.1.4, now within timestamp + ttl, addressed to this endpoint, and sent by the signer from its registered URL.
   - Code: [edge.ts:287 action ↔ path](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L287) · [edge.ts:293 MESSAGE_EXPIRED](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L293) · [edge.ts:302 recipient, sender](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L302) · [time.ts:52 messageValidity()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-wire/src/time.ts#L52)
6. **fd-edge** (replay): The same message_id with the same body gets the original answer again; with another body, MESSAGE_ID_REUSED. Concurrent copies wait for the first answer.
   - Code: [edge.ts:323 replay store](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L323)
7. **Session policy** (settings.ts): For a website session's messages only: FD's L1 rules (JVAL), the request's time order in its transaction, and stop after a failed step.
   - Code: [edge.ts:333 policy.check](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L333) · [settings.ts:56 check()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/settings.ts#L56) · [jval.ts:64 runTests()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/jval.ts#L64)
8. **Issuer model** (the bank's answer): Simulator hands issuer and index messages to IssuerModel, which answers only from what it holds: quote prices and seals a quote, create opens the ledger, guarded runs the version guard, index serves discovery.
   - Code: [edge.ts:345 handler.handle](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L345) · [Simulator.handle()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-simulator/src/index.ts#L49) · [issuer.ts:1612 IssuerModel.handle()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-simulator/src/issuer.ts#L1612) · [issuer.ts:336 quote()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-simulator/src/issuer.ts#L336)
9. **fd-edge** (the answer): Checks its own answer against the schema, then returns it: HTTP 200 with the result (SYNC), or 202 with an ACK and a scheduled signed callback (ASYNC). Any refusal above is HTTP 200 with a NACK.
   - Code: [edge.ts:371 own answer checked](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L371) · [edge.ts:437 nack()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L437) · [edge.ts:453 schedule()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L453)
10. **Engine** (record it): Every exchange fd-edge records reaches the engine, which finds the session, binds a flow's first message to its expectation, appends it to the transaction's apiList in Redis and stores the payload in automation-db.
   - Code: [engine.ts:199 evidence subscription](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L199) · [engine.ts:359 onExchange()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L359) · [engine.ts:335 takeExpectation()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L335) · [engine.ts:445 store()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L445)
11. **Judge** (L2 checks): Finds the flow step the message completes and runs the checks in order: replay, refusals, states, declared, terms. A finding marks the step ERROR.
   - Code: [engine.ts:433 judged()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L433) · [judge.ts:32 judge()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/judge.ts#L32) · [checks/index.ts:23 CHECKS](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/checks/index.ts#L23)

### 3.2 The website presses Start or Proceed

*Door 2 · flows/new, flows/proceed, flows/current-status.* The flow screen calls the backend as for any domain; for an FD session the backend sends the call to the FD workbench instead of the mock service.

1. **Website backend** (flow controller): newFlow, proceedFlow and getCurrentStateFlow handle the flow screen's calls, as for every domain.
   - Code: [flowController.ts:273 newFlow()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/controllers/flowController.ts#L273) (frontend) · [flowController.ts:240 proceedFlow()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/controllers/flowController.ts#L240) (frontend) · [flowController.ts:207 getCurrentStateFlow()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/controllers/flowController.ts#L207) (frontend)
2. **Website backend** (the FD switch): buildMockBaseURL sees an FD session and points the call at the FD workbench; the axios interceptor adds the control token in place of the services' API key.
   - Code: [utils/index.ts:6 buildMockBaseURL()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/utils/index.ts#L6) (frontend) · [fdWorkbenchService.ts:40 fdMockUrl()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/services/fdWorkbenchService.ts#L40) (frontend) · [utils/axios.ts:40 control token](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/utils/axios.ts#L40) (frontend)
3. **Playground** (control()): Checks the control token and passes /control/workbench/* to the workbench routes.
   - Code: [playground.ts:333 control()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/playground.ts#L333) · [playground.ts:344 workbenchRoute()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/playground.ts#L344) · [routes.ts:31 workbenchRoute()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/routes.ts#L31)
4. **Engine** (flows/*): newFlow opens the transaction, proceed continues it, currentStatus returns the flow map the screen draws.
   - Code: [engine.ts:528 newFlow()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L528) · [engine.ts:546 proceed()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L546) · [engine.ts:516 currentStatus()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L516)
5. **Engine + mapper** (what next): actOn rebuilds the flow map from the apiList with the mock service's rules and finds the next step. If it is the workbench's, it sends it; if the participant's, it records an expectation and listens. In testing mode the issuer session waits for the investor-app session.
   - Code: [engine.ts:567 actOn()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L567) · [mapper.ts:132 buildFlowMap()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/mapper.ts#L132) · [mapper.ts:162 nextStep()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/mapper.ts#L162) · [engine.ts:577 testing-mode wait](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L577)
6. **Directives** (the flow's script): Each step's directive comes from FD's build in automation-db and is joined to the session's flow; set-up such as expiring a quote runs before the step.
   - Code: [engine.ts:226 flowOf()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L226) · [directives.ts:87 loadDirectives()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/directives.ts#L87) · [engine.ts:631 prepare()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L631)
7. **Engine** (dispatch()): Sends the workbench's step: as investor app through the builders, as issuer through the issuer model's push. Then sets flow status back to AVAILABLE and carries on.
   - Code: [engine.ts:651 dispatch()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L651) · [builders/index.ts:43 sendInvestorStep()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/builders/index.ts#L43) · [builders/issuer.ts:21 sendIssuerStep()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/builders/issuer.ts#L21)

### 3.3 The workbench sends a message

*Outbound · requests, callbacks and webhooks.* Whether the workbench speaks as the investor app or as the issuer, the message is built, checked against its own schema, signed and sent by fd-edge.

1. **Builders** (build the body): One builder per action, in its action group's file. It fills the body from what the flow carries (quote, application and version, consents, deposit) and applies the step's directive.
   - Code: [builders/index.ts:43](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/builders/index.ts#L43) · [builders/booking.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/builders/booking.ts) · [carry.ts:62 FlowKit](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/carry.ts#L62) · [directives.ts:185 applyMutations()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/directives.ts#L185)
2. **Issuer model** (bank webhooks): For a webhook the flow names (on_kyc_status, on_deposit_booked, on_lifecycle_event…), push builds it from what the bank holds.
   - Code: [issuer.ts:756 push()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-simulator/src/issuer.ts#L756)
3. **fd-edge** (send()): Builds the context (ids, timestamp, ttl), checks the body against the schema unless a fault is meant, signs it, sends it over HTTPS and judges the answer against what the spec says comes back.
   - Code: [edge.ts:465 send()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L465) · [edge.ts:559 judgeAnswer()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L559)
4. **fd-wire** (signing): BLAKE2b-512 digest of the body, the signing string (created, expires, digest), Ed25519, the Authorization header: byte-identical to ONDC's SDK.
   - Code: [auth.ts:29 authorizationHeader()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-wire/src/auth.ts#L29) · [crypto.ts:72 bodyDigest()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-wire/src/crypto.ts#L72) · [crypto.ts:76 signingString()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-wire/src/crypto.ts#L76)
5. **Engine** (learn and record): The exchange is recorded like an inbound one; carry learns what the answer produced for the next step.
   - Code: [engine.ts:359 onExchange()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L359) · [carry.ts:43 learn()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/carry.ts#L43)

### 3.4 A session is created

*Website · Scenario Testing.* The same form as every domain. FD is added to the domain list and the session gets FD's flows for its role.

1. **Config service** (domain list): FD is listed like any domain: its build is in automation-db, so the config service's /ui/senario includes it and the backend passes the list on unchanged. The website adds only FD's label.
   - Code: [configController.ts:26 getSeanrioFormData()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/controllers/configController.ts#L26) (frontend) · [scenario/constants.ts:42 FD label](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/frontend/src/pages/scenario/constants.ts#L42) (frontend)
2. **Website backend** (flows for the role): createSessionService asks the config service for FD's flows, filtered by role tag (INVESTOR-UNDER-TEST or ISSUER-UNDER-TEST); a testing-mode session gets every flow.
   - Code: [sessionService.ts:47 createSessionService()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/services/sessionService.ts#L47) (frontend) · [fdWorkbenchService.ts:36 fdRoleFlowFilter()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/services/fdWorkbenchService.ts#L36) (frontend)
3. **Config service** (/ui/flow): Serves FD's flows from its build in automation-db, unchanged.
   - Code: shared service, unchanged
4. **Engine** (reads the session): The engine reads the session from Redis when a flow starts, and works out which participant a URL belongs to; in testing mode, seller and buyer are its own halves.
   - Code: [engine.ts:243 session()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L243) · [engine.ts:268 ownParticipant()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L268) · [engine.ts:279 sessionAt()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L279)

### 3.5 A pasted payload is validated

*Schema Validation page · Protocol Playground.* The website sends the payload to an api-service's test/<action>; for FD the FD workbench answers.

1. **Protocol Playground** (FD module): For FD the playground is an editor and validator: it loads one of FD's 13 flows from the build with each step's spec example, and its L1 Validation sends the payload on. Everything FD-specific in the playground is in its fd/ folder.
   - Code: [protocol-playground/fd/fd-playground.ts](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/frontend/src/pages/protocol-playground/fd/fd-playground.ts#L1) (frontend) · [use-fd-flows.ts](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/frontend/src/pages/protocol-playground/fd/use-fd-flows.ts) (frontend)
2. **Website backend** (validatePayload): For an FD session the payload goes to the FD workbench's api-service path.
   - Code: [flowController.ts:137 validatePayload()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/controllers/flowController.ts#L137) (frontend) · [fdWorkbenchService.ts:43 fdApiServiceUrl()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/services/fdWorkbenchService.ts#L43) (frontend)
3. **Playground router** (test/<action>): Door 1's test path goes to the validator, not fd-edge.
   - Code: [playground.ts:279 test path](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/playground.ts#L279)
4. **Validator** (L0 + L1): Every schema error as pointer: problem, then the action's JVAL rules from FD's build; an ACK, or a NACK listing one problem per line.
   - Code: [validate.ts:70 validatePayload()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/validate.ts#L70) · [validate.ts:27 schemaLines()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/validate.ts#L27) · [validate.ts:47 ruleSource()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/validate.ts#L47) · [jval.ts:88 evaluate()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/jval.ts#L88)

### 3.6 Generate Report

*Door 2 · /control/workbench/report.* The website's Generate Report sends the completed REPORTABLE flows; the FD workbench builds the report in the report service's format.

1. **Website backend** (generateReport): For an FD session the request goes to the FD workbench's report.
   - Code: [flowController.ts:30 generateReport()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/controllers/flowController.ts#L30) (frontend) · [fdWorkbenchService.ts:46 fdReportUrl()](https://github.com/ONDC-Official/automation-frontend/blob/cd48cf349997143ec673b11905c7891d0571f509/backend/src/services/fdWorkbenchService.ts#L46) (frontend)
2. **Report** (generateReport()): Per flow from its payloads in automation-db: L0 and L1 per message, the L2 result recorded live, the flow sequence, continuity (timestamp, bap and bpp identity) and journey checks; then the report service's HTML, saved to automation-db.
   - Code: [report/index.ts:65 generateReport()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/report/index.ts#L65) · [report/continuity.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/report/continuity.ts) · [report/journey/](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/report/journey/index.ts) · [report/html.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/report/html.ts)

### 3.7 FD's build reaches the website

*Once per spec or flow change.* FD is built and stored like any domain, so the config service and website need no FD code.

1. **fd/spec** (the source): The pinned protocol, 13 flow files with directives, generated attributes, actions and validations.
   - Code: [spec/ondc-fd-protocol.yaml](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/spec/ondc-fd-protocol.yaml) · [spec/flows/FIXED DEPOSIT/](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/spec/flows/FIXED%20DEPOSIT/fd_booking.yaml) · [spec/supplements/error-codes.yaml](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/spec/supplements/error-codes.yaml)
2. **fd:describe** (generated parts): Generates x-attributes, x-supported-actions and the L1 JVAL rules from the protocol and the flows.
   - Code: [describe.ts:266 validationTests()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/tools/fd-build/src/describe.ts#L266) · [describe.ts:153 supportedActions()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/tools/fd-build/src/describe.ts#L153)
3. **fd:build** (the domain build): Checks every flow against the route table, then writes the build every domain has, with each step's directive in mock.defaultPayload.fdScenario.
   - Code: [build.ts:165 buildFd()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/tools/fd-build/src/build.ts#L165)
4. **fd:load** (into automation-db): Stores the build; the config service serves its flows and the engine reads its directives.
   - Code: [tools/fd-build/src/cli.ts](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/tools/fd-build/src/cli.ts)

### 3.8 The workbench restarts

*keeper.ts.* Running flows survive a restart: the workbench's own state is snapshotted to Redis.

1. **Keeper** (save): Shortly after each recorded message (batched), and on close, snapshots the issuer's holdings, the engine's memory and fd-edge's replay store to FD_WORKBENCH_STATE::<issuer id>, expiring 30 days after the last write.
   - Code: [keeper.ts:51 changed()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/keeper.ts#L51) · [keeper.ts:60 save()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/keeper.ts#L60) · [engine.ts:130 snapshot()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L130) · [edge.ts:127 replaySnapshot()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/packages/fd-edge/src/edge.ts#L127)
2. **Keeper** (restore): At start it restores all three, so long journeys and replays still find their objects and original answers.
   - Code: [playground.ts:261 new StateKeeper](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/playground.ts#L261) · [keeper.ts:40 restore()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/keeper.ts#L40) · [engine.ts:175 restore()](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/engine.ts#L175)

## 4. How the test scenarios are powered

Every FD test is a short **script** (a flow file). The workbench reads it and plays the other side, adding **one twist** (a *directive* on a step) that creates the situation being tested. The checker then confirms the participant reacted as the protocol says.

```text
script (fd/spec/flows) → fd:build → automation-db → config service → website session
→ you press Start → the workbench plays the other side → the twist at its step
→ the checker (L2) → green or red, and the report
```

**Who plays the twist.** When your **bank** is tested, the workbench is the investor app and puts the twist in its own messages (builders). When your **app** is tested, the workbench is the bank and makes the twist happen on its side (issuer model). The same checker judges both.

| Scenario (flow file) | Tests | Twist | Directive | Passes when |
|---|---|---|---|---|
| `fd_booking` | either side | None: the baseline journey | — | Every step answered correctly; the deposit matures at the quoted amount |
| `fd_cancelled_after_funding` | either side | Bank reports waiting for video KYC, the investor cancels, a refund starts | `userInputs.state: VERIFICATION_PENDING`, `refundState: INITIATED` | REFUND_PENDING, refund started and read back |
| `fd_consent_withdrawn` | either side | The booking consent is withdrawn after booking | `userInputs.purpose: DEPOSIT_BOOKING` | WITHDRAWN, one outcome per data category, with the basis for what is kept |
| `fd_stale_version` | your bank | Confirm sent on the previous version | `staleVersion: true` | `FD-PROTOCOL-0011` with the current version in `reference`; re-read and confirm succeed |
| `fd_party_conflict` | your bank | Second party submission carries another PAN | `mutate` the PAN, `expectError: FD-PROTOCOL-0012` | `FD-PROTOCOL-0012` with the PAN's fieldPath; the first PAN stands |
| `fd_replayed_request` | your bank | nominee_register sent again, same message id and bytes | `retry: true` | The original answer and callback, never new ones |
| `fd_replaced_quote_digest` | your bank | After a re-quote, confirm with the old quote's seal | `requote: true`, `wrongDigest: true` | `FD-PRODUCT-0011`; the confirm on the new quote succeeds |
| `fd_answer_times` | your bank | quote_request, application_read, kyc_status_read 20× each | — (64 steps) | Enough timings to score each published P95 (3 s, 2 s, 5 s) |
| `fd_quote_expired` | your app | The bank lets the quote expire before confirm | `expectError: FD-PRODUCT-0007` (sets up `expireQuote`), `requote: true` | The app re-quotes with `previousQuoteId` and continues |
| `fd_redelivered_booking` | your app | “Booked” delivered five times at once | `deliveries: 5` | Each acknowledged identically; one deposit |
| `fd_out_of_order` | your app | The older KYC update is held 3 s so the newer arrives first | `staleSnapshot: true` | The app keeps the highest version |
| `fd_document_rejected` | your app | The bank asks for a document again | `on_action_required RESUBMIT_DOCUMENT`, `isCorrection: true` | A correction on the current version; books on the same application |
| `fd_vkyc_window_lapsed` | your app | Waiting for video KYC, then refund pending, refund started and completed | `state`/`refundState` per step | The app follows each state and ends REFUNDED |

**The directive vocabulary** ([directives.ts:23](https://github.com/ONDC-Official/automation-framework/blob/44a6300c415bac84b468e7a98376fbf79d3fe402/fd/apps/playground/src/workbench/directives.ts#L23)):

| Directive | Effect |
|---|---|
| `retry` | Send the step's request again, same message id and bytes (scenario 35) |
| `staleVersion` | Confirm at the application's previous version (→ FD-PROTOCOL-0011) |
| `wrongDigest` | Confirm with the replaced quote's digest (→ FD-PRODUCT-0011) |
| `mutate` | `$.path=<json>` edits to the message before it is signed |
| `expectError` | The refusal code this step (or its callback) must get |
| `deliveries` | Deliver the bank's webhook this many times, concurrently, byte for byte |
| `staleSnapshot` | The callback arrives late, after a newer snapshot (scenario 38) |
| `expect` | Declared checks on the participant's message: `$.path = <json>`, `present`, `absent` |
| `termsMatchQuote` | The message's terms hash to the quote's termsDigest |
| `userInputs` | `requote`, `isCorrection`, `state`, `refundState`, `purpose` for the step |

**Testing mode** (`https://testing`): two tabs, a seller session (tests the workbench bank) and a buyer session (tests the workbench investor app). Each tab drives the other side: the seller tab makes the workbench investor app send its requests, the buyer tab makes the workbench bank send its webhooks. Every message is a real signed HTTPS message through fd-edge, recorded once on a shared transaction and shown in both tabs.

## 5. How messages are checked

**Every incoming message, in fd-edge's order.** The first failure ends it: HTTP 200 with a `NACK` and a code.

| # | Check | Refused with |
|---|---|---|
| 1 | Route: the path names an action | 404 (unknown path) |
| 2 | Size: body ≤ 8 MiB | FD-PROTOCOL-9110 MESSAGE_TOO_LARGE |
| 3 | Signature: key from the Registry verifies the digest (skipped if Header Validation is off) | FD-PROTOCOL-9103 SIGNATURE_INVALID · FD-PARTICIPANT-9101 unknown signer |
| 4 | JSON: the body is a JSON object | FD-PROTOCOL-9101 BODY_NOT_JSON |
| 5 | Schema (L0): the action's request schema | FD-PROTOCOL-9102 SCHEMA_VIOLATION, with fieldPath |
| 6 | Action, version: context.action is the path's; version 0.1.4 | FD-PROTOCOL-9104 · 9106 |
| 7 | Time to live: now ≤ timestamp + ttl | FD-PROTOCOL-9105 MESSAGE_EXPIRED |
| 8 | Recipient, sender: addressed here; signed by the sender it names, from its registered URL | FD-PROTOCOL-9107 · 9108 |
| 9 | Replay: same id + body: original answer; other body | FD-PROTOCOL-9109 MESSAGE_ID_REUSED |
| 10 | Session policy: L1 rules, request time order, stop after a failed step | 9102 · 9105 · FD-PROTOCOL-9112 |
| 11 | Handler: the bank's or index's answer; unknown or another app's object | FD-PROTOCOL-9111 · FD-PARTICIPANT-9102 |

**Three levels**, live and in the report:

- **L0**: the action's JSON schema from the pinned spec.
- **L1**: signature, envelope and context (fd-edge, fd-wire); FD's protocol rules as JVAL (`spec/validations`), live when Protocol Validations is on.
- **L2**: the flow's own checks (`checks/`, run by `judge.ts`); a finding makes the step ERROR.

## 6. Where the state lives

| Store | Key or path | Written by | Holds |
|---|---|---|---|
| Redis | `<sessionId>` | website backend, engine | The session: flows, settings, flowMap, transactionIds |
| Redis | `<txId>::<subscriberUrl>` | engine | The transaction's apiList: every message in the flow |
| Redis | `<subscriberUrl>` | engine | The expectation a participant's first request binds to |
| Redis | `FLOW_STATUS_<txId>::<subscriberUrl>` | engine | AVAILABLE / WORKING |
| Redis | `FD_WORKBENCH_STATE::<issuer id>` | keeper | Bank holdings, engine memory, replay store; 30 days |
| automation-db | FD's build | `fd:load` | Flows with directives, attributes, validations |
| automation-db | `POST /payload` | engine | Each flow message's payload |
| automation-db | `report/PW_<sessionId>` | report | Saved report and per-flow results |
| Files | `fd/.playground/` | fd-edge, playground | Keys, TLS, control token (0600), masked evidence |

## 7. Dependency on the protocol

The pinned spec (`0.1.4-draft`, SHA-256 `7b5b8efb…`) is the single source of truth; every tool refuses a spec that does not match the pin.

- **Generated from the spec, follows a change automatically** (regenerate): routes, schemas, error catalogue, templates, attributes, supported actions, L1 rules. New or renamed fields, enums, constraints, paths and codes need no code changes.
- **Hand-written against the spec, a developer updates it** (about 4,400 lines): the bank's business rules (`issuer.ts`), the money maths and digest member list (`fd-engine`), one builder per action, the L2 and journey checks, the 13 flows and directives, the P-1…P-15 interpretation decisions.

| Protocol change | Work |
|---|---|
| New optional field, enum value, constraint, renamed path | Regenerate only |
| New required field | Regenerate; the builder and the bank must fill it (tests fail until they do) |
| New action | Regenerate; a builder, a bank handler, a flow step |
| Changed state machine or business rule | The bank and the checks |
| Changed interest, withdrawal or digest rules | `fd-engine` and its reference figures |
| Changed signing | `fd-wire` |

The upgrade recipe is in [`fd/DEVELOPING.md`](../DEVELOPING.md) ("Change the protocol"). Known upcoming change: **0.1.5-draft** (entity classes, NRI, HUF) waits until it is merged upstream.

## 8. Commands

```bash
cd fd && npm ci
npm run verify          # typecheck, spec bundle and describe checks, spec check, generated files, every test
npm run playground      # the FD workbench on https://localhost:7443 (workbench mode: FD_WORKBENCH_REDIS, FD_WORKBENCH_DB, FD_WORKBENCH_DB_KEY)
npm run participant     # the test participant (page on :7445)
npm run fd:describe && npm run fd:build && npm run fd:load   # FD's build into automation-db
npm run harness         # the independent harness against a running workbench
node --test apps/playground/test/workbench.test.ts    # all 13 flows end to end in both roles
```

## 9. Known limits and open questions

- `document_read` needs a document the bank holds, and a newly booked deposit gets none.
- Discovery is tested with an investor app only.
- Two FD adaptations of the mock service's rules: SUCCESS for a SYNC answer without `error`; a deliberate replay is kept as its own step.
- Open with the owner: routing the gateway path `/api-service/ONDC:FIS14:FD/0.1.4/*` to the FD workbench; showing the reason of an L2 failure on the website itself.
- Open with the FD working group: 38 workbench error codes the spec does not allocate; asynchronous discovery for gateway mode; a GET's signature does not bind its path.
- Further reading: [`fd/DEVELOPING.md`](../DEVELOPING.md) (how to change anything), [`fd/README.md`](../README.md), [`fd/CLAUDE.md`](../CLAUDE.md) (decisions and status), [ADR 0001](adr/0001-single-process-state.md).

_Line numbers are those of the pinned commits. After the code moves on, follow the function names or regenerate the links._
