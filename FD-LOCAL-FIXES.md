# FD local fixes tracker

Every fix or workaround made locally (in this folder) to get FD running, with the real fix it still needs.
Nothing here is committed or pushed. Update this file whenever a local fix is added, changed or upstreamed.

Status: **local** = patched only on this machine · **upstream** = real fix merged in its repo · **open** = gap known, nothing done yet

## Gaps fixed locally

| # | Gap | Local fix (where) | Real fix needed (repo) | Status |
|---|---|---|---|---|
| 1 | db-service drops the FD route table (`meta.fdRoutes`): its `@ondc/build-tools` is the released 0.0.32, same version number as the FD build but without FD code; config-service answers "No FD route table" | Image `fd-full-db:dev` (`fd-full/build.sh images`): automation-db + local FD `build-tools-0.0.32.tgz` + override `ondc-code-generator` 1.0.2 tgz; then re-ran `ondc-tools push-to-db` | Publish FD build-tools under a new version; bump it in automation-db and `tooling/versions.env` | local |
| 2 | Behind nginx, the API service's async call to the mock is canceled (`context canceled`); `eligibility_check` never reached the mock | Generated, git-ignored `api-service/nginx/default.conf`: `upstream … keepalive 16` + `proxy_set_header Connection ""`. Original kept in `fd-full/nginx-default.conf.generated`. **Lost whenever `build-api-service.sh` reruns: reapply** | Async call in the API service (beckn-plugins / ONIX) must not use the incoming request's context; or the nginx template in api-service-generator gets keep-alive | local |
| 3 | report-service has no route table, every FD report FAILs | `CONFIG_SERVICE_URL: ${CONFIG_SVC}` in `fd-full/docker-compose.fd.yml` | Add `CONFIG_SERVICE_URL` to the framework's compose/deploy config for report-service (or make it read `CONFIG_SERVICE`/`CONFIG_SVC` like the others) | local |
| 4 | `@ondc/fd-contract` (engine) is not published, so playground and report-service can't install it | Images `fd-full-mock:dev` and `fd-full-report:dev` vendor an `npm pack` of `automation-fd-contract` | Publish `@ondc/fd-contract`; point both `package.json`s at the version | local |
| 5 | report-service build: engine needs Node ≥ 20; dropping the lock file gives TS2339 (`split` on `string\|string[]`) | `fd-full-report:dev`: `node:20-alpine`, lock file kept, `npm install --package-lock-only` | report-service Dockerfile → Node 20 with the engine dependency | local |
| 6 | Playground `package.json` points at Vidit's path `../../fd-workbench/automation-fd-contract` | `automation-mock-playground-service` `package.json` + lock: `file:../automation-fd-contract` (uncommitted) | Goes away once #4 is published | local |
| 7 | automation-backoffice backend build fails (TS2345) with `@types/express ^5.0.0` | `automation-backoffice/backend/package.json`: `@types/express` pinned to `4.17.21` (uncommitted, 8 Dec) | Fix the types in automation-backoffice (not FD-specific) | local |
| 8 | FD API service needs identity, registry, internal key, CA | `fd-full/docker-compose.fd-api.yml` (env from `fd-stack/keys/workbench.env`, `FD_REGISTRY_URL`, `IN_HOUSE_REGISTRY`, `FD_REQUIRE_HTTPS=false`, `PWB_INTERNAL_KEY`, `SSL_CERT_FILE`) | Deploy config for the FD API service (real keys, registry, HTTPS on) | local |
| 9 | Playground and report-service need FD settings | `fd-full/docker-compose.fd.yml` (`FD_SPEC`, `FD_SUBSCRIBER_ID`, `FD_SUBSCRIBER_URL_BASE`, `FD_REGISTRY_URL`, signing key, `PWB_INTERNAL_KEY`, `/fd` volume) | Deploy config | local |
| 10 | fd-stack hard-codes Vidit's framework path | 6 files in `fd-stack` edited to this folder; `keys/`, `tls/` generated (test-only) | fd-stack reads the path from an env var | local |
| 11 | Vidit's private repos (`fd-stack`, `fd-harness`, `fd-protocol`, `automation-fd-contract`) aren't readable from this account (404) | 15 Dec (P0-11): `fd-stack/` and `fd-harness/` copied from the 20 Nov snapshot in `../fd-local-setup/fd-workbench/` (without `node_modules`, `dist`, `keys`, `tls`, `reports`); the engine is this repo's `automation-fd-contract/` (`7014317`). All git-excluded | Access to the repos, or move them to the org | local |
| 12 | The FD spec branch `draft-FIS14FD-0.1.4` isn't on this machine (and a `draft-*` push deploys) | 15 Dec (P0-11): `local-tooling/spec-config/` copied from the snapshot's `to_pwb.py` output (`specs-fd/config`, 20 Nov) and passed as `FD_SPEC_DIR` to `fd-stack/build.sh` and `seed.mjs`; no spec branch created | CI release of the spec branch (tracker P1-11) | local |
| 13 | `fd-stack/build.sh` runs plain `git` in the submodules, which refuses them here ("dubious ownership"); `seed.mjs` needs the playground's `node_modules`, which the submodule checkout doesn't have | 15 Dec (P0-11): `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0='*'` on the build command only (global git config untouched); `FD_STACK_NODE_DEPS` pointed at an installed scratch export of mock `d0c2422` | Fix the folder ownership; fd-stack installs its own node deps | local |
| 14 | `@ondc/fd-contract` is unpublished, and the new `@ondc/fd-flowgen` needs it in tests (spec pin, T-S1) | 15 Dec (P2-04): fd-flowgen `devDependencies` `"@ondc/fd-contract": "file:../automation-fd-contract"`. fd-flowgen lives at `automation-framework/fd-flowgen/` (own git repo, git-excluded) because this setup can't write outside the workspace | Publish `@ondc/fd-contract` (tracker P1-06); create the org repo for fd-flowgen | local |

## Side effects to undo or keep in mind

| Where | Change | Undo |
|---|---|---|
| root `.env` | `build-api-service.sh` rewrote `API_SVC` → `http://api-service:80/api-service` | restore from `fd-full/.env.before-api-build` |
| `fd-full/up.sh` | bash 3.2 fix for an empty `BUILD` array | our own script, nothing to undo |
| automation-specifications | local branch `draft-FIS14FD-0.1.4` | **never push** |
| other folder `fd-protocol-beckn-final` | its 18 containers removed (14 Dec, on request); images, volumes, files untouched | rebuild there if needed |

## Gaps still open (no local fix yet)

| Gap | Where |
|---|---|
| ~~Two spec revisions in play~~ **Retracted 15 Dec (P2-04): not a gap.** The row claimed the gate and the engine use different spec revisions, because `deriveRouteTable` gave `624cd25f…` on `local-tooling/spec-config/specs/openapi.yaml` and `98fafece…` on the contract fixture. That compared two formats, not two revisions: `to_pwb.py` deliberately flattens callbacks and adds `x-fd-kind`/`x-fd-callback`/`x-fd-in-reply-to`, and the engine's `deriveRouteTable` doesn't read that form. Checked: the fd-protocol source spec is byte-identical to the contract fixture; `to_pwb.py` on it reproduces `spec-config` exactly (`diff -rq`); the `fd_routes.yaml` baked into `pwb-fd-api:dev` has `tableHash` `98fafece…`, the same as the engine's, with 0 field differences. Pinned in fd-flowgen `spec/0.1.4` | — |
| Gateway doesn't reject wrong-module calls or calls to routes the workbench should receive | beckn-plugins (fd-gate) |
| A refused first message isn't recorded | API service / recorder |
| Certificate keys can't rotate | automation-db |
| Merge conflicts: specifications #2524, beckn-plugins #21, recorder #6, report-service #453 | those PRs |
| Onboarding data: API consumer row, one certificate requirement per FD role | deploy / db |
| 12 of 13 FD flows not run on the full workbench (only `fd_booking`, PASS) | testing |
| "Protocol playground not working for FD" (reported by user) | not investigated |
| Report can lose flows when the recorder's transaction cache expires: fd-gate audits with `cache_ttl_seconds: 0` (`fd-gate/audit.go:104`), so the recorder applies `RECORDER_CACHE_TTL_SECONDS_DEFAULT` (`grpc_audit.go:110`; code default 0) to the `<txn>::<subUrl>` cache ui-backend reads. Locally it was **300 s until 1 Dec** and is **345600 s (4 days) since commit `72e46e2`** (`docker-env/recorder-service.env:3`). If the variable is unset, the code default 0 applies and the recorder writes the key with **no expiry** (`config.go:97`; `cache.go` `Set(…, 0)`), so records never expire. The deployed value comes from GitHub vars (`deployment-dev.yaml:64`) and is unknown. (Re-corrected 15 Dec: an earlier edit wrongly said the 300 s was `RECORDER_API_TTL_SECONDS_DEFAULT`; validation report VR-06) | fd-gate sends the session life (tracker P1-04) + FD report reads Mongo payloads; confirm the deployed value (tracker X5) |
| Issuer under test can't start: ui-backend `createSessionService` drops `subscriberId` (workaround: `PUT /sessions` with it, `SET_SUBSCRIBER_ID=1` in `fd-full/run-all.sh`) | ui-backend; plan P1 |
| Beckn regression run on a deployed environment | testing |
| No FD kill switch: FD can't be switched off without a redeploy (proposed: `FD_ENABLED` in ui-backend, mock, report-service). Kept open, 15 Dec | ui-backend, mock, report-service |
| Mock body limit 8 MiB applies to every domain (`automation-mock-playground-service/src/server.ts:69`); proposed: per route, FD routes only. Kept open, 15 Dec | playground mock |
