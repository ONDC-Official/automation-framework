# Protocol Workbench (automation-framework) — with the FD POC

This repo is the ONDC Protocol Workbench umbrella: docker compose, scripts and one git submodule per service
(`automation-*`). It runs the Beckn-based domains today. We are adding **FD (`ONDC:FIS14:FD`, spec 0.1.4)**, a
non-Beckn REST protocol, **inside the same services**, as a POC, with flows generated from each participant's
declared capabilities.

## Start here (FD work)

Read in this order; everything a developer or Claude needs is in `docs/fd/`:

1. `docs/fd/README.md` — what FD on the workbench is, status, glossary, where every piece of code lives.
2. `docs/fd/ARCHITECTURE.md` — target architecture: components, request hops, Beckn isolation.
3. `docs/fd/DEVELOPMENT-PLAN.md` — two merge tracks (Vidit's PRs, ours), rules, phases, PR list.
4. `docs/fd/SEAM-CONTRACT.md` — the interfaces both tracks code against. **Code to this, not to someone's branch.**
5. `docs/fd/POC.md` — the POC slice, task by task, with done criteria. Pick the next unchecked task.
6. `docs/fd/FLOW-GENERATOR.md` — the approved generator (rules, skeletons, blocks, checks) and the 0.1.4 re-base.
7. `docs/fd/DECISIONS.md` — decided and still open. Log new ones there.
8. `FD-SETUP.md` (local FD stack, step by step) and `FD-LOCAL-FIXES.md` (every local workaround and its real fix).

Detail tables: `docs/fd/reference/` (request walk-through per scenario, storage, interfaces, gaps/risks/tests).

## Rules (FD)

- **Beckn must not change.** Every FD change in a shared service sits behind `isFdDomain(domain)` (or its own
  container/key prefix). The else-branch is today's code. A PR that changes Beckn output does not merge: run the
  Beckn baseline (`/fd-before-pr`).
- **Two tracks, never mixed.** Vidit's code is on `feat/fd-workbench` in each repo — never commit or push to it.
  Ours goes on `feat/fd-flowgen-<area>`, as PRs stacked on his branch until his merges. Our code lives in our own
  package/folders and touches his files only at the 5 hook points in `docs/fd/DEVELOPMENT-PLAN.md`.
- **Verify against the FD spec, never from memory.** Sources of truth: the developer guide
  https://fd-ten-eta.vercel.app/docs and the spec `fd-protocol/spec/ondc-fd-protocol.yaml` (0.1.4). Before saying a
  field, enum, reserved value, order or error code exists (or doesn't), search the spec, including `$ref` targets and
  `x-fd-reserved-values`. The guide's prose is normative where the spec is silent. If they disagree, log it in
  `docs/fd/DECISIONS.md` with both quotes (`/fd-spec-check`).
- **Flow generator: flow-shaping inputs only.** The capabilities form asks a field only if some rule in the capability
  map reads it. Amounts, tenures, rates, names are run-time checks, not declaration inputs.
- **Generated flows are dark until parity.** A session without a declaration gets the fixed `to_pwb.py` flows.
- **Log every local workaround** in `FD-LOCAL-FIXES.md` (gap, local fix, real fix, status) in the same change
  (`/fd-log-fix`).
- **Never push** `draft-FIS14FD-*` branches of `automation-specifications`: a `draft-*` push deploys.
- Don't put personal details (names, emails) in requests to outside services.

## Where things are

| Path | What | In git? |
|---|---|---|
| `automation-*` | service submodules; 7 point at `feat/fd-workbench` | yes (submodules) |
| `docs/fd/` | FD plan, contract, POC tasks, decisions | yes |
| `.claude/commands/fd-*.md` | the FD slash commands below | yes |
| `archived/fd-plan/` | the **approved flow generator** (`flowgen/index.html`), its pack and tests — source for O1 | to commit (DECISIONS open #6) |
| `archived/fd-swagger/` | FD spec 0.1.2 copy used by the archived tool | to commit |
| `automation-fd-contract/` | `@ondc/fd-contract` source (the engine), shared as the contract baseline: commit `7014317`, version `0.0.0`, identical to the 20 Nov snapshot `635544d`; upstream commit not yet recorded (DECISIONS open #9) | yes, on `users/jainrisha/fd-plan-poc` |
| `automation-beckn-plugins/`, `fd-harness/`, `fd-stack/`, `fd-protocol/`, `local-tooling/` | clones of Vidit's repos and the local FD build tools | no — clone per `FD-SETUP.md` |
| `fd-full/` | scripts that run FD on the full local workbench (`build.sh`, `up.sh`, `run-all.sh`, compose files) | scripts to commit (not `.build/`, `logs/`, `node_modules/`) |
| `fd-docs/` | sources of the published plan pages | no (local) |

## Commands

- `/fd-onboard` — orient a new developer: read the docs, check local setup, show the next POC task.
- `/fd-spec-check <field|action|value>` — look something up in the FD spec and guide before using it.
- `/fd-before-pr` — the checks every FD PR must pass (Beckn baseline, FD tests, ours).
- `/fd-log-fix` — record a local workaround in `FD-LOCAL-FIXES.md`.

## Base workbench

`README.md`, `LOCAL_SETUP.md` (orientation and setup), `DEBUGGING.md`, `SETUP.md`. Domain API services are generated
by `scripts/build-api-service.sh` into `api-service/` (git-ignored).
