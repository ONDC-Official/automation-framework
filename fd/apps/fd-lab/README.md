# fd-lab (`apps/fd-lab`)

The developer tools around the FD workbench, kept out of it. **Nothing here is on the website's
path**: the website uses `npm run workbench` (`apps/fd-workbench`), which carries none of this.

fd-lab plugs into a workbench as a `WorkbenchExtension` (`apps/fd-workbench/src/server.ts`). It runs
in the workbench's own process, because its tools need the workbench's keys and its live exchange
log, and it adds routes behind the workbench's control token. The workbench never imports fd-lab
(`apps/fd-workbench/test/structure.test.ts` checks this).

```bash
npm run lab                  # the workbench with fd-lab plugged in: console at https://localhost:7443/
npm run lab:demo             # a built-in demo participant runs 23 checks against a fresh workbench
npm run lab:scenarios        # the playable certification scenarios against a fresh workbench's own issuer
npm run lab:scenarios -- --only 17,34 --report report.html
npm run lab:keygen           # a signing key pair for your app, as the Registry takes it
npm run lab:sign -- --key <privateKey> --subscriber <id> --ukid <k> --body body.json
```

`npm run lab` takes the workbench's own options (`--port`, `--host`, `--origin`, `--state`, `--http`)
and environment (`FD_WORKBENCH_REDIS`, `FD_WORKBENCH_DB`, `FD_WORKBENCH_DB_KEY`). With them, it serves
the website exactly as `npm run workbench` does, plus the tools below.

## What it adds to a running workbench

| Route | What it does |
|---|---|
| `GET /` | The console: the workbench's identities, register an app, send any action by hand, live exchanges with findings |
| `GET /control/actions` | Every action, with its route and templates |
| `GET /control/compose/<action>` | A body the workbench would send for that action |
| `POST /control/send` | `{action, to, params?, body?}`: the workbench sends the action, signed, to a registered participant |
| `GET /control/exchanges`, `GET /control/events` | The exchange log (`?since=<seq>`), and the same live as Server-Sent Events |
| `GET /control/scenarios`, `POST /control/scenarios/run` | The 60 certification scenarios, and playing them against an issuer |
| `POST /control/sweep` | The workbench's investor app sends the coverage journey to an issuer (the test participant's `drive`) |
| `POST /control/investor-app/run` | The investor-app pack (IA-1..IA-7) against an investor app |
| `GET /control/report`, `/control/report.html` | fd-judge's verdict on a participant (`?participant=<id>[&since=][&groups=]`) |
| `GET`/`POST /control/clock` | The issuer's business clock (`{"advance": "PT46M"}`, `{"advanceMs": n}`, `{"reset": true}`) |

Every `/control/*` route needs the workbench's control token (header `x-fd-control-token`, or `?token=`).
The console served to a browser on this machine has it filled in.

## Files

| Path | What it holds |
|---|---|
| `src/lab.ts` | `labExtension()`: the routes above |
| `src/console/console.html` | The console page |
| `src/commands/demo.ts` | The demo participant `lab:demo` runs |
| `src/cli.ts` | The command line: `start`, `demo`, `scenarios`, `keygen`, `sign` |
| `src/index.ts` | The public surface (`@ondc-fd/lab`), used by the test participant (its `drive` uses the sweep) |
| `test/` | The lab end to end (`lab.test.ts`), the scenarios (`scenarios.test.ts`), participants the workbench does not own (`participants.test.ts`) |

Adding a developer tool: an endpoint in `src/lab.ts` or a command in `src/cli.ts`, with a test here.
Never in `apps/fd-workbench`.
