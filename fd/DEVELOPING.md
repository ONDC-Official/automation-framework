# Developing the FD workbench

How to change FD on the workbench: a flow, a check, an action, a rule or the protocol. Each recipe
below lists the files to touch, in order, and how to see the change working. For what FD on the
workbench is and how to run it, see `README.md`, "FD on the Beckn workbench". For a flow file's format
and the directive table, see `spec/README.md`.

FD follows the Beckn workbench's process: a domain's build goes into automation-db, the config
service serves its flows to the website, and the domain's mock and api-service run them. The
difference is that FD's mock and api-service are the FD workbench, because FD is REST (GETs, SYNC
answers, async callbacks and webhooks). Nothing here touches the Beckn services.

## Where things live

| You want to change | It lives in | Picked up by |
|---|---|---|
| The protocol (actions, schemas, errors, rules in prose) | `spec/src/` → bundled into `spec/ondc-fd-protocol.yaml` (pinned) | everything: route table, schemas, templates, builds |
| A flow (its steps, who it tests, what each step does differently) | `spec/flows/FIXED DEPOSIT/<flowId>.yaml`, listed in `spec/flows/index.yaml` | `fd:build` → automation-db → the website and the FD workbench |
| Field docs, action graph, L1 rules shown on the website | generated into `spec/attributes/`, `spec/actions/`, `spec/validations/` | `npm run fd:describe`; never edit by hand |
| What a directive means and where it can be played | `apps/playground/src/workbench/directives.ts` | the workbench and the test participant |
| How the workbench's investor app sends an action | `apps/playground/src/workbench/builders/<group>.ts` (one file per spec action group) | the workbench (issuer under test) and the test participant (investor app) |
| How the workbench's issuer answers, and its webhooks | `packages/fd-simulator/src/issuer.ts` (`IssuerModel`, a facade: its action → handler table) over `bank/<concern>.ts` (`pricing`, `applications`, `push` for webhooks, `deposits`, `holdings`, `index-desk`; what it holds in `bank/state.ts`) | the workbench (investor app under test) and the test participant (issuer) |
| L2 checks on a participant's messages | `apps/playground/src/workbench/checks/<kind>.ts`, listed in `checks/index.ts` | `judge.ts`, on every recorded message |
| L0/L1 on delivered messages (schema, signature, envelope, ids, time) | `packages/fd-edge/src/edge.ts` (`handle()`, eight numbered steps) over `inbound/` (`signer.ts`, `message.ts`, `replay.ts`, `answer.ts`, `rejection.ts`), and `packages/fd-wire/` | every message in and out |
| L0/L1 on pasted payloads (Schema Validation page, Protocol Playground) | `apps/playground/src/workbench/validate.ts` with `jval.ts` (rules from the build's `x-validations`) | `test/<action>` on the FD workbench |
| The mock's flow rules (pending step, dispatch, SUCCESS/ERROR) | `apps/playground/src/workbench/mapper.ts`, `engine.ts` (with `records.ts` per session and transaction, `memory.ts` its maps and pruning, `flow-source.ts` flows and directives) | `/control/workbench/mock/flows/*` |
| What the investor-app side remembers through a flow | `apps/playground/src/workbench/carry.ts` (`Carry`, `learn`) | the builders |
| The report for an FD session (Generate Report) | `apps/playground/src/workbench/report/index.ts` (per message: L0, L1, the step's L2; per flow: steps complete, journey); `report/html.ts` (the report service's layout) | `POST /control/workbench/report` (the website backend's FD switch) |
| Journey checks across an issuer's messages in the report | `apps/playground/src/workbench/report/journey/<kind>.ts`, listed in `journey/index.ts` | the report, for an issuer under test |

The rest of `workbench/`: `flow.ts` (the flow types), `json.ts` (shared helpers), `keeper.ts` (state
in Redis across a restart), `routes.ts` (the mock endpoints and FD's domain constants), `redis.ts`,
`counterparty.ts` (the narrow `WorkbenchParts` the engine needs), `constants.ts`, `errors.ts`.

### Where a request comes in (apps/playground/src)

| Part | File |
|---|---|
| Composition root: builds every part once and wires the doors; handles nothing itself | `playground.ts` |
| Door 1, the protocol: api-service `seller`/`buyer` and `test/<action>`, and the FD paths, into fd-edge | `http/protocol.ts` |
| Door 2, the control API: the token gate, then routers in order | `http/control.ts` |
| The workbench's own control endpoints (`/info`, participants, `/actions`, `/compose`, `/send`, `/clock`, `/exchanges`, `/events`) | `http/core.ts` |
| The website's flow calls (`/control/workbench/*`) | `workbench/routes.ts` |
| The mock Registry's lookup | `http/registry.ts` |
| Registered participants (reserved ids, register, remove) | `registration.ts` |
| The standalone console: scenarios, sweep, investor-app pack, judge report, console page, certification, sessions, demo | `lab/` |

The rule (a test in `workbench.test.ts`): `workbench/`, `http/`, `registration.ts`, `state.ts` and
the test participant never import `lab/`, `playground.ts` or `cli.ts`; only `playground.ts` wires the
lab in. A new control endpoint is a router added to the list in `playground.ts`, not an edit to
`http/control.ts`.

## Add a flow

1. Write `spec/flows/FIXED DEPOSIT/<flowId>.yaml` (copy the closest existing flow). Set `underTest`
   to the role it tests (`INVESTOR_APP`, `DEPOSIT_ISSUER` or both): a session gets only its role's
   flows. List the steps with `api:` and a `description`. Where a step does something other than
   the action as the journey sends it, give it a `scenario:` (directives, `spec/README.md`).
2. Add it to `spec/flows/index.yaml`.
3. `npm run fd:describe` (a flow can add to the action graph), then `npm run fd:build`. The build
   refuses a step that is not an FD action, a callback without its request, or an unknown directive.
4. `FD_DB_KEY=<key> npm run fd:load`. The FD workbench reads the directives again within a minute,
   so it does not need a restart. Open a new session on the website to see the flow.
5. Test. The end-to-end test plays the flows as the config service serves them, kept in
   `apps/playground/test/fixtures/fd-flows.json`. After the load, refresh that file (the test "the
   config service's flows (the fixture) are the FD build's flows" fails until you do, and prints
   the command). Optionally, add what the flow must end with to `OUTCOMES` in
   `apps/playground/test/workbench.test.ts`. Then run `npm run verify`.

A flow that asks for a directive on an action it cannot be played on is refused when it starts,
with the reason. It never runs silently as something else.

## Add a check to one step (no code)

Give the step `expect:` lines in its flow file:

```yaml
  - api: on_deposit_booked
    description: The deposit is booked at the quoted maturity amount
    scenario:
      expect:
        - '$.message.deposit.state = "BOOKED"'
        - '$.message.deposit.maturityAmount present'
        - '$.message.error absent'
      termsMatchQuote: true
```

The path is checked on the participant's message for that step: the investor app's request, or the
issuer's answer or callback. Then rebuild and load (steps 3–4 above).

## Add a kind of check (code)

Use this for a rule that spans messages, or that every flow should get without asking.

1. Write `apps/playground/src/workbench/checks/<kind>.ts` exporting a `Check`. It gets the message
   (`kind`: request, answer, ack or callback), the step it completes, the flow and the transaction
   so far. It returns `findings` (one line each, `<step key>: <problem> (<json pointer>)`), and
   `success: true` only when the message settles the step on its own.
2. Add it to `CHECKS` in `checks/index.ts`, and to the list in the test "each check kind is listed
   once".
3. If a flow must switch it on, add a directive (below) and read it from `step.scenario`.
4. In `test/workbench.test.ts`, write a test that breaks the rule once and asserts the finding,
   and one that a correct message passes. All end-to-end flows must still pass: a check that fails
   a correct participant is wrong.

## Add a journey check (the report)

Use this for a rule about the issuer's messages across a whole flow (the quote's terms reaching the
deposit, versions, refunds), judged when the report is generated rather than live.

1. Write `apps/playground/src/workbench/report/journey/<kind>.ts` exporting a `JourneyCheck`. It gets
   one of the issuer's messages (`kind`: answer, or request for a callback or webhook; `request`: the
   investor app's request it answers) and the ledger: what the investor app knows from the messages
   before it. It returns findings, each `<problem> (<json pointer>)`. If it needs something the
   ledger does not keep, add it to `Ledger` and to `record` in `journey/context.ts`.
2. Add it to `JOURNEY_CHECKS` in `journey/index.ts`, and to the test "each journey check kind is
   listed once".
3. In `test/report.test.ts`, break the rule once in the correct journey and assert that exactly that
   finding comes back. Every flow's report in `test/workbench.test.ts` must still PASS: a journey
   check that flags a correct issuer is wrong.

## How the report reads (same format as a Beckn domain's)

Generate Report for an FD session is answered by `workbench/report/`, in the report service's
request, layout and saved record. Each flow card has the report service's two sections:

**Flow Sequence Errors** (the report service's wording). Every step of an FD flow is mandatory:
- `Error: flow '<flow>' is missing N mandatory step(s): <steps>. These must all be exercised…`
- `Error: Expected '<action>' after '<previous>', but found '<actual>'.` for a step the flow skipped
- `Error: flow '<flow>' ran N mandatory step(s) whose payloads are missing from the workbench payload DB…`

**Validation Errors**, one block per message (`<action>_<n>`, its ACK or NACK and error), in order:

| Line | From | Who gets it |
|---|---|---|
| `L0+L1 (schema + JVAL business rules): <action> passed schema + L1 validation`, or one line per problem | the action's request schema and FD's L1 rules (`spec/validations`) | every message with a body |
| `Issue with sync response: …` | the action's SYNC answer schema | a SYNC answer that fails it |
| `context.timestamp … strictly after the previous call's timestamp`, `context.bap_id/bap_uri/bpp_id/bpp_uri is stable since the first call` | `report/continuity.ts`, a port of the report service's continuity checks | every message with a context (the timestamp: requests only, not a deliberate replay) |
| `[<flow>] FD-RPL/REF/WHK/EXP/TRM-001: …` | the step's L2, as judged live (`checks/`, ids in `checks/index.ts`) | each check that applied: a passed line, or one failed line per finding |
| `[<flow>] FD-APP/QOT/PAY/DEP/RFD/CAN/STA/ACT/CON-001: …` | the journey checks (`report/journey/`, ids in `journey/index.ts`) | the issuer's messages, issuer under test only |

A flow is Valid when it has no sequence error and no failed line, as the report service decides.
The `[<flow>] <id>: …` form is the one Beckn's L2 lines use (`[<flow>] MF-CTX-001: …`).

## Session settings (the website's validation toggles)

`workbench/settings.ts` applies a website session's `sessionDifficulty` to its messages, as the
Beckn workbench does (automation-api-service validation-controller, validate-context,
async-validations), through fd-edge's `InboundPolicy`:

| Setting (default) | FD |
|---|---|
| `headerValidaton` (on) | off: the signature is not checked; the evidence notes `SIGNATURE_NOT_CHECKED` |
| `protocolValidations` (on) | FD's L1 rules run live; the first broken rule is a NACK (`SCHEMA_VIOLATION`, its field) |
| `timeValidations` (on) | a request older than its transaction's latest message is a NACK (`MESSAGE_EXPIRED`). Requests only: the issuer's callbacks may arrive out of order (scenario 38) |
| `stopAfterFirstNack` (off; the Scenario page turns it on) | once a step has failed, later messages are a NACK (`FD-PROTOCOL-9112 FLOW_STOPPED_AFTER_NACK`). A refusal the flow expects is not a failure |

Traffic outside a website session (scenarios, the console, tests) keeps fd-edge's checks only.

## Add a directive

1. `directives.ts`: its member in `FdScenario` with a one-line comment. If it is meant for one
   action, add a row to `PLAYED_ON`. If the workbench's issuer must set something up for it, see
   `ERROR_SET_UP` and `issuerScript`.
2. `tools/fd-build/src/build.ts`, `DIRECTIVES`: how the build checks its value.
3. Act on it: in the builder that sends it (`builders/`), the issuer (`issuer.ts`), or the check
   that judges it (`checks/`).
4. A row in the directive table in `spec/README.md`.
5. Use it in a flow, and test that flow end to end in both roles it tests.

## Add an action

An action comes from the protocol, so first change `spec/src/` (below). Then:

- **The investor app sends it**: one entry named after the action in
  `builders/<its x-fd-action-group>.ts`. The context gives you the kit (`k.send`, `k.onApplication`,
  `k.quote`), the templates (`sim.compose`), what the flow carries (`c`) and guards (`needApp()`,
  `needDeposit()`, …) that fail with a clear reason. Record anything a later step needs in `Carry`
  (`carry.ts`). The test "every action the investor app sends has a builder" fails until it exists.
- **The issuer answers it**: one line in `IssuerModel`'s handler table (`packages/fd-simulator/src/issuer.ts`)
  and a method in the `bank/` module for its concern.
  The issuer answers only from what it holds; refuse an unknown object with `FD-PROTOCOL-9111`.
  Every answer is checked against the spec's schema in `packages/fd-simulator/test/issuer.test.ts`.
- **The issuer sends it as a webhook**: its case in `bank/push.ts`, and an interpretation note
  (P-n) at the top of `issuer.ts` if the spec leaves a choice.

## Add or change an L1 rule

The L1 rules in the build (`x-validations`) are generated from the protocol's schemas: context,
required members, enums and formats, per action (`tools/fd-build/src/describe.ts`,
`validationTests`). To change one, change the schema in `spec/src/` and run `npm run fd:describe`.
To add a kind of rule for every action, extend `validationTests`, and the evaluator (`jval.ts`) if
it needs a new operator.

A rule the schemas cannot state belongs to fd-edge if it holds for every delivered message
(signature, envelope, ids, time), or to a check kind (above) if it spans messages.

## Change the protocol

```bash
edit spec/src/…
npm run spec:bundle          # rebuilds spec/ondc-fd-protocol.yaml
# update the pin: the bundle's SHA-256 into spec/ondc-fd-protocol.yaml.sha256 and into
# appliesToSpecSha256 in spec/supplements/error-codes.yaml
npm run generate             # route table, schema bundle, error catalogue, templates
npm run fd:describe          # attributes, action graph, L1 rules
npm run fd:build && FD_DB_KEY=<key> npm run fd:load
npm run verify
```

Restart the FD workbench and the test participant after a protocol change: they load the route
table and schemas at start. Error codes the spec does not allocate go in
`spec/supplements/error-codes.yaml` as workbench codes, never into the spec.

## Seeing it work

```bash
npm run verify                        # what CI runs: typecheck, spec checks, generated files, every test
node --test apps/playground/test/workbench.test.ts    # the workbench alone: layout, L2, every flow end to end
npm run participant                   # the test participant, page on :7445
```

On the website, open a session for FD in the role your flow tests, using the test participant's
subscriber URL for that role, and run the flow. A step's L2 findings make it ERROR on the flow
screen.

## Rules that keep it right

- Never edit generated files (`packages/*/generated/`, `spec/attributes|actions|validations/`,
  `traceability/`). `npm run verify` fails if they differ from what the generators write.
- The issuer never invents an answer. If it does not hold the object, it refuses.
- A flow's behaviour comes from its file. Do not add per-flow special cases in code. If a flow
  needs new behaviour, add a directive.
- Every check has a test that breaks it once. Every flow passes end to end in each role it tests.
- No FD code goes into the Beckn api-service, mock, report service or automation-db.
