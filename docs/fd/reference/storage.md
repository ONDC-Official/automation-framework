<!-- Exported 2026-12-15 from the published build plan. From now on this file is the source of truth: edit it here. -->

# Storage: where every FD schema, config and record lives

> **Pending [SEAM-CONTRACT v2](../SEAM-CONTRACT.md) (draft, 15 Dec, not signed):** flow ids, the `FD_FLOWS` key and Redis DB, L3 handling (`validate` scripts), the UI entry shape, the declaration shape and hook H2's placement described here are v1. v2 changes them; this page is converted after sign-off (tracker P0-13).

## Chain from spec to services

| Stage | Repo | What |
|---|---|---|
| Source | fd-protocol | `spec/ondc-fd-protocol.yaml`: OpenAPI 3.1 with `x-fd-*` (34 paths, routes, callers, modes, errors, requirement ids) |
| Spec branch | automation-specifications | `draft-FIS14FD-0.1.4`, written by `to_pwb.py`: `config/specs/openapi.yaml` (spec, unedited), `actions/`, `errors/`, `attributes/`, `validations/`, `flows/` (hand-written, retired after parity) |
| Build | build-tools | `build.yaml` with `x-fd-routes`: the route table and its `tableHash` (sha256) |
| Database | db-service (Mongo) | `push-to-db` writes `build_meta` (`meta.fdRoutes`), `build_flows`, `build_validations`, `build_attributes`, `build_docs`, `build_changelog`, keyed by domain + version |
| API service | api-service-generator | The FD container bakes in `fd_routes.yaml`, the routers, and JSON Schemas per action from the code generator; fd-gate logs the `tableHash` it loaded |
| Services | config-service | Serves the route table (`/api-service/fdRoutes`) to the mock, report-service and UI; Beckn flows (`/ui/flow`) as today |

## Build-time artefacts

| What | Where | Store | Written by | Read by |
|---|---|---|---|---|
| FD spec (all schemas, enums, `x-fd-*`) | fd-protocol → spec branch `config/specs/openapi.yaml` | Git, versioned by branch | to_pwb.py, by a person | build-tools; the mock and report-service via `FD_SPEC` |
| Per-action JSON Schemas (L0) | Inside the FD API service image | Image, rebuilt per spec version | code generator at build | fd-gate on every message |
| Route table | `build_meta.meta.fdRoutes` in Mongo; `fd_routes.yaml` in the API image | Mongo + image | build-tools, push-to-db | fd-gate, fdtransport; config-service → mock, report-service, UI endpoints box |
| Error catalogue, requirement map | The spec itself (`Error.x-fd-error-codes`, `x-fd-requirements`) | Git | spec owners | engine, generator, report-service |
| Hand-written flows from `to_pwb.py` | `build_flows`, domain ONDC:FIS14:FD | Mongo | push-to-db | nothing at run time after parity (P3); then removed |
| Flow generator pack | `@ondc/fd-contract`, `pack/0.1.4/`: `capability-map.yaml`, `skeletons.yaml`, `blocks/`, `supported-values.yaml`, `pack.lock` | npm package, versioned | workbench team (approved design) | flow generator |
| Mock scheme set (M-1, M-2, M-R) | `@ondc/fd-contract`, `pack/0.1.4/schemes/` | npm package | workbench team | generator; engine as issuer |

## Run-time records

| Record | Key / place | Lives | Writer | Notes |
|---|---|---|---|---|
| Session | `` (Redis DB 0, existing) | 48 h | ui-backend | for FD also `subscriberId`, the declaration, the plan and the four hashes; the existing `flowConfigs` holds the generated list |
| Session record | Mongo session document via `upsertSession` (existing) | kept | ui-backend | two optional FD fields, the declaration and the plan, for the report and a later certificate |
| Generated runner configs | `FD_FLOWS::` (Redis DB 1, beside config-cache) | 48 h | mock `/fd/flows` | one config per flow, in the shape the runner already reads |
| Flow progress | the runner's existing transaction keys | existing | playground mock | unchanged |
| Engine state | `FD_ENGINE_STATE::::` (Vidit's) | 5 h → 48 h | FD hook | application versions, quotes, digests, timers |
| Replay records | fd-gate store (Redis) | per spec TTL | fd-gate | original response per `message_id` |
| Transaction cache | `::` (existing) | **300 s today** → 48 h for FD | recorder | fd-gate sends `cache_ttl_seconds` = session life; Beckn keeps its default |
| Evidence (every payload) | Mongo `Payload` via db-service `/api/sessions/payload` (existing) | kept | recorder | the FD report reads it by session id, not from the cache |
| Report | Mongo `Report` (existing) | kept | report-service | verdicts, findings, the four hashes |
| Certificate (later) | Mongo `certificates` (Vidit's PR #45) | kept | db-service | set aside for now |

## Version hashes pinned per session

| Hash | Of | Pins |
|---|---|---|
| specSha | sha256 of `openapi.yaml` on the spec branch | the spec the session runs on |
| tableHash | already computed by build-tools; fd-gate logs it | the routes fd-gate enforces |
| packSha | `pack.lock` of the flow generator pack | the rules that made the flows |
| declarationSha | sha256 of the JCS form of the snapshot | what the participant declared |

## Questions and answers

**Where is the schema an incoming message is checked against?**  
In the FD API service image: the code generator compiles a JSON Schema per action from the spec branch, and fd-gate applies it (L0). The engine then checks session rules from the same spec (L2), and the step's expect is checked in the FD hook (L3).

**Is there more than one copy of the spec?**  
One source: `openapi.yaml` on the spec branch. Everything else is derived from it at build time. Each service checks the copy it holds against the session's `specSha` and `tableHash`; on a mismatch `/fd/flows` refuses to start the session instead of running on a drifted copy.

**Where do capability-generated flows live, and why not in `build_flows`?**  
Runner configs in `FD_FLOWS::` beside the mock's config-cache; the list in the session's existing `flowConfigs`; the plan on the Mongo session record. `build_flows` holds one set per domain and version for every tester. Generated flows belong to one participant's declaration, so they are per session.

**Why did reports lose earlier flows, and what fixes it?**  
fd-gate's audit sends `cache_ttl_seconds: 0`, the recorder turns 0 into `RECORDER_CACHE_TTL_SECONDS_DEFAULT` (300 s in `docker-env/recorder-service.env`), and ui-backend builds the report list from that cache. Fix, FD only: fd-gate sends the session life, and the FD report reads payloads from Mongo by session id.

**What happens when the spec moves to 0.1.5?**  
A new branch `draft-FIS14FD-0.1.5`, a new API image, a new `pack/0.1.5/` in `@ondc/fd-contract`. A running session stays on the hashes it started with; new sessions pick the new version.

**Can an FD key collide with a Beckn key?**  
No. FD keys carry an `FD_` prefix (`FD_FLOWS::`, `FD_ENGINE_STATE::`) that no Beckn code reads or writes. The session and the transaction cache are shared structures, but each entry belongs to one session of one domain; FD only adds fields and a longer TTL on its own entries.

**Why keep the declaration and plan in Mongo when Redis has them?**  
Redis entries expire with the session. The report, and later a certificate, must show what was declared and which flows it produced, long after the session ends. The existing session record carries them.

**Who may change a stored schema?**  
Only the spec owners, through fd-protocol, and only by releasing a new version. The workbench never edits a schema; the pack changes only through the approved flow-generator process (triage, golden diff, sign-off).

