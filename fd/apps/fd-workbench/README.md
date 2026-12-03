# FD workbench (`apps/fd-workbench`)

One Node.js process (port 7443) that does, for the FD domain, the jobs a Beckn domain gives to three
services, plus FD's counterparty:

| Beckn workbench | Here | Folder |
|---|---|---|
| automation-api-service: receives participant calls, session validations, `test/<action>`, records every message | the same | `src/fd-api-service/` |
| automation-mock-playground-service: `flows/new`, `flows/proceed`, `flows/current-status`, the flow map, the mock's own messages | the same | `src/fd-mock-service/` |
| automation-report-service: `generate-report` | the same | `src/fd-report-service/` |
| The ONDC Registry (mocked until its team supports FD) | `v2.0/lookup` and registered participants | `src/fd-registry/` |

The FD protocol itself (transport, signing, routes, schemas, the issuer model, calculations) is in
`packages/`. The test participant, which plays the participant under test, is its own app:
`apps/fd-test-participant/`. The developer tools (the console, sending by hand, the demo, scenarios,
the coverage sweep, the investor-app pack, the judge's report, the test clock, keygen, sign) are their
own app too, `apps/fd-lab/`, which plugs into the workbench through `WorkbenchExtension` (`src/server.ts`).
Nothing here imports it.

```bash
npm run workbench          # https://localhost:7443; with FD_WORKBENCH_REDIS (and FD_WORKBENCH_DB) it serves the website
npm run lab                # the same, with fd-lab's developer tools plugged in (console at /)
npm run lab:demo           # 23 end-to-end checks against a fresh workbench
npm run verify             # typecheck, spec and generated-file checks, every test (including this layout's)
```

## How the code is organised

| Path | What it holds |
|---|---|
| `src/cli.ts` | The command line: `start` |
| `src/commands/start.ts` | Starting from a command line, shared with `npm run lab` (which passes fd-lab as an extension) |
| `src/server.ts` | Builds every part and serves HTTPS; `route()` sends each path to its part. `WorkbenchExtension`: where fd-lab plugs in |
| `src/index.ts` | The public surface (`@ondc-fd/workbench`), used by the test participant and fd-lab |
| `src/constants.ts` | The domain, the website's api-service paths, the workbench's own ids |
| `src/workbench-parts.ts` | What the workbench is made of, and the run target flows and scenarios send with |
| `src/fd-api-service/` | `recorder.ts` (every message of a website session, judged and stored), `session-validations.ts` (the session's toggles), `validate-payload.ts` (`test/<action>`) |
| `src/fd-mock-service/` | `flow-routes.ts`, `service/flows/process-flow.ts` (`FlowProcessor`), `service/flows/mapper/` (the flow map, as Beckn's), `service/cache/` (Redis records and the workbench's memory), `service/generate/` (the workbench's own requests and webhooks), `types/` |
| `src/fd-report-service/` | `report-routes.ts`, `services/report-service.ts`, `services/journey/` (journey checks), `templates/generate-report.ts` |
| `src/fd-registry/` | `registry.ts`: the mock Registry |
| `src/validations/` | `l1/jval.ts` (FD's L1 rules), `l2/judge.ts` and `l2/checks/` (the flow's own checks on each step) |
| `src/certification/` | Certification runs, decisions and sessions (FD only) |
| `src/state/` | The state folder (keys, TLS, control token, participants) and the snapshot kept in Redis |
| `src/cache/redis-cache.ts` | A minimal Redis client |
| `src/utils/` | JSON helpers and the serial queue |

Rules, checked by `test/structure.test.ts`, so the layout cannot drift:

1. **Each part imports only the parts below** (and `packages/`). There is no cycle.

   | Part | May import |
   |---|---|
   | `fd-api-service` | `fd-mock-service`, `validations`, `utils` |
   | `fd-mock-service` | `workbench-parts.ts`, `cache`, `utils` |
   | `fd-report-service` | `fd-api-service`, `fd-mock-service`, `validations`, `utils` |
   | `validations` | `fd-mock-service`, `utils` |
   | `fd-registry` | `state` |
   | `certification` | `workbench-parts.ts`, `state` |
   | `state` | `cache` |
   | `commands` | `server.ts` |
   | `server.ts`, `cli.ts`, `index.ts` | anything (they wire the parts together) |

2. **Another part is reached only through its `index.ts`**, its public surface. An `index.ts` only
   re-exports. Tests may reach inside a part to test it.
3. **Nothing imports fd-lab** (`apps/fd-lab`). The developer tools plug into the workbench, never the
   reverse, so the workbench the website runs carries none of them.
4. **Names:** a part that stands in for a Beckn part has the Beckn name with `fd-` in front; inside it,
   Beckn's own file names where there is a counterpart. File names say what the file holds and are
   unique across the app. Nothing is called "playground".

## Where to add things

| To add | Where | Then |
|---|---|---|
| A request the workbench's investor app sends | one entry, named after the action, in its action group's file in `apps/fd-workbench/src/fd-mock-service/service/generate/investor-app/` | the test that every investor-app action has a builder |
| A webhook the workbench's issuer sends | its case in `IssuerModel.push` (`packages/fd-issuer-model/src/issuer.ts`) | a flow that names it, in `apps/fd-workbench/test/fd-mock-service/process-flow.test.ts` |
| A flow directive | `apps/fd-workbench/src/fd-mock-service/service/flows/directives.ts` (type, parsing, where it is played) | `unplayable()` refuses it anywhere else |
| An L2 check | a file in `apps/fd-workbench/src/validations/l2/checks/`, listed in `check-list.ts` | a test that breaks it once |
| An L1 rule | `spec/validations/`, then `npm run fd:describe` | `npm run verify` |
| A session validation toggle | `apps/fd-workbench/src/fd-api-service/session-validations.ts` | `apps/fd-workbench/test/fd-api-service/session-validations.test.ts` |
| A journey check in the report | a file in `apps/fd-workbench/src/fd-report-service/services/journey/`, listed in `journey-checks.ts` | `apps/fd-workbench/test/fd-report-service/journey-checks.test.ts` |
| A Redis record | `apps/fd-workbench/src/fd-mock-service/service/cache/workbench-cache.ts` | give it an expiry |
| Something to remember across a restart | `apps/fd-workbench/src/fd-mock-service/service/cache/workbench-memory.ts` (`snapshot`/`restore`, bump `MEMORY_FORMAT`) | the restart test |
| A new flow | `spec/flows/`, then `npm run fd:build` and `npm run fd:load` | the e2e fixture test |
| A protocol change | `spec/src/`, then `npm run spec:bundle` and `npm run generate` | `npm run verify` |
| A new part of `src/` | the folder, its `index.ts`, and its line in `ALLOWED` (`apps/fd-workbench/test/structure.test.ts`) and in the table above | the structure test |
| A developer tool (anything the website does not use: a console view, a by-hand endpoint, a runner) | `apps/fd-lab/src/lab.ts` (an endpoint) or `apps/fd-lab/src/cli.ts` (a command), never here | `apps/fd-lab/test/lab.test.ts` |
