# FD Workbench – Local Setup (Vidit's plan, PR #1534)

The exact steps used to set up the FD (`ONDC:FIS14:FD` 0.1.4) workbench in this folder, why each was done,
and every place this setup differs from Vidit's own machine. Companion to `SETUP.md` (the base workbench).

- Plan being set up: https://github.com/ONDC-Official/automation-framework/pull/1534 (draft, open)
- Branch name used across all repos: `feat/fd-workbench`
- Rule followed: **everything lives inside this folder** (`~/Documents/fd-final-protocol`). Nothing outside it.
- Started: 2026-12-14

---

## The picture: what gets built

Vidit's plan adds FD to the **existing** workbench components rather than building a new service.
For a local run he uses `fd-stack`: an isolated Docker project (`pwb-fd`, own network and ports)
so it never touches the normal local stack.

| Container | What it is | Host port |
|---|---|---|
| `redis` | Redis 7 | 16379 |
| `recorder` | automation-recorder-service (`feat/fd-workbench`), DB save and push off | – |
| `api` | the FD API service, generated from the spec branch `draft-FIS14FD-0.1.4` with the FD plugins | 17039 |
| `mock` | automation-mock-playground-service (`feat/fd-workbench`) with the `@ondc/fd-contract` engine | 13000 |

Outside Docker, on the host:
- the **registry stub** (from `fd-harness`) on 18088;
- the **participant under test** (`fd-harness` investor app on 4100, or issuer on 4200);
- **TLS proxies** (`fd-stack/tls-proxy.mjs`): FD URIs must be https, so 4443 → 4100, 4444 → 4200, 17443 → 17039.

---

## Folder layout after setup

```
fd-final-protocol/                      automation-framework, on branch feat/fd-workbench
├── automation-*/                       its submodules (7 of them moved to feat/fd-workbench, see Step 2)
├── FD-SETUP.md                         this file
├── automation-beckn-plugins/           clone, feat/fd-workbench      (Go plugins: fd-gate, fd-transport)
├── automation-fd-contract/             clone, main (private)         (@ondc/fd-contract, the contract engine)
├── fd-stack/                           clone, main (private)         (the isolated Docker stack + e2e scripts)
├── fd-harness/                         clone, main (private)         (independent FD investor app, issuer, registry stub)
├── fd-protocol/                        clone, feat/fd-workbench (private)  (the FD spec + converter to_pwb.py)
└── local-tooling/                      built here (see Step 4)       (FD-capable build tools)
    ├── src/                            the three tool repos, feat/fd-workbench
    ├── vendor/                         their packed .tgz files and build logs
    └── spec-worktree/                  git worktree of the local spec branch (Step 5)
```

The six extra folders are **not** part of automation-framework. They are listed in `.git/info/exclude`
(local only, never committed), so `git status` in this repo doesn't show them.

---

## Step 1 – Switch this repo to Vidit's branch

```bash
git fetch origin feat/fd-workbench
git switch -c feat/fd-workbench --track origin/feat/fd-workbench
```
What the branch changes in this repo: `scripts/build-api-service.sh` (pinned tools, several spec branches
side by side, FD route with raw URI and 8 MiB bodies), `LOCAL_SETUP.md`, `DEBUGGING.md`, debug compose and
VS Code configs, and new submodule pointers.

Before this, the old fd-plan work was archived: committed on local branch `feat/fd-flow-generator`,
tagged `archive/fd-plan`, removed from GitHub and from the working copy.

## Step 2 – Move the submodules to their FD commits

First checked that none of them had uncommitted work (all 7 were clean):
```bash
for s in automation-config-service automation-db automation-frontend automation-mock-playground-service \
         automation-recorder-service automation-report-service automation-specifications; do
  git -C $s status --porcelain
done
```
Then:
```bash
git submodule update --init automation-config-service automation-db automation-frontend \
  automation-mock-playground-service automation-recorder-service automation-report-service automation-specifications
```

| Submodule | Now at (`feat/fd-workbench`) |
|---|---|
| automation-config-service | 29f7113 |
| automation-db | 517433b |
| automation-frontend | d84710d |
| automation-mock-playground-service | d0c2422 |
| automation-recorder-service | 97183f9 |
| automation-report-service | 68787ae |
| automation-specifications | 8e3d2d3 |

Not moved (the PR doesn't touch them): `automation-backoffice` (keeps your local `@types/express` edit),
`automation-report-pramaan`.

`automation-frontend` was on branch `main-tech` (a13164e). That branch still exists:
`git -C automation-frontend switch main-tech` returns to it.

## Step 3 – Clone Vidit's repos into this folder

```bash
# keep them out of automation-framework's git (local file, never committed)
cat >> .git/info/exclude <<'EOF'
/automation-beckn-plugins/
/automation-fd-contract/
/fd-stack/
/fd-harness/
/fd-protocol/
/local-tooling/
EOF

gh repo clone ONDC-Official/automation-beckn-plugins -- -b feat/fd-workbench
gh repo clone vidit-bhatia/automation-fd-contract
gh repo clone vidit-bhatia/fd-stack
gh repo clone vidit-bhatia/fd-harness
gh repo clone vidit-bhatia/fd-protocol
git -C fd-protocol switch feat/fd-workbench      # to_pwb.py (the converter) only exists here: PR #7
```
Access: your GitHub account can read all four private repos. It can't read `ondc-onboarding-api`
(only needed for go-live, later).

## Step 4 – Build `local-tooling` (the FD-capable build tools)

**Why:** the released npm tools can't build an FD branch. FD support lives in three open PRs, all on
`feat/fd-workbench`, with the **same version numbers** as the released tools:

| npm package | Repo (PR) | Version |
|---|---|---|
| `@ondc/build-tools` | automation-utils/build-tools (#2): derives the FD route table | 0.0.32 |
| `ondc-code-generator` | automation-validation-compiler (#2): FD schemas from the route table | 1.0.2 |
| `@ondc/api-service-generator` | automation-api-service-generator (#34): generates FD API services | 1.1.2 |

`local-tooling` is not in any repo, and nothing documents how Vidit made his. It was rebuilt here to match
what `build-api-service.sh` expects of `PWB_TOOLING_DIR`: a copy of `automation-specifications/tooling/`
(`package.json`, `versions.env`, `node_modules`) with these three packages swapped for local builds.

```bash
mkdir -p local-tooling/src local-tooling/vendor && cd local-tooling/src
gh repo clone ONDC-Official/automation-utils -- -b feat/fd-workbench
gh repo clone ONDC-Official/automation-validation-compiler -- -b feat/fd-workbench
gh repo clone ONDC-Official/automation-api-service-generator -- -b feat/fd-workbench

# build order: the code generator first (the other two depend on it)
for d in automation-validation-compiler automation-utils/build-tools automation-api-service-generator; do
  (cd $d && npm ci && npm run build && npm pack --pack-destination <local-tooling>/vendor)
done
```
Then in `local-tooling/`:
- `versions.env` copied from `automation-specifications/tooling/versions.env` (Node 20; plugins and ONIX image pins);
- `package.json` with the three dependencies as `file:vendor/<package>.tgz`, and an `overrides` entry so every
  package uses the local `ondc-code-generator`;
- `npm install`.

Checked: the installed tools contain the FD code (`build-tools/dist/fd/route-table.js`,
`api-service-generator/.../create-fd-adapter.js`).

## Step 5 – Generate the FD spec branch `draft-FIS14FD-0.1.4` (local only)

**Why:** the build reads a domain from a branch of `automation-specifications`. The FD branch is generated by
`fd-protocol/spec/to_pwb.py` and is **not on GitHub**: pushing a `draft-*` branch deploys it.
**Never push this branch.**

A domain branch is `main` plus a `config/` folder. A git worktree is used, so the submodule's own
checkout doesn't move:
```bash
git -C automation-specifications worktree add -b draft-FIS14FD-0.1.4 <root>/local-tooling/spec-worktree origin/main
rm -rf local-tooling/spec-worktree/config
python3 fd-protocol/spec/to_pwb.py --out local-tooling/spec-worktree/config --branch-name draft-FIS14FD-0.1.4
#   → 35 requests, 15 callbacks, 10 webhooks, 24 error codes, 14 flows
git -C local-tooling/spec-worktree add -A config && git -C local-tooling/spec-worktree commit -m "..."
```
Result: local branch `draft-FIS14FD-0.1.4` (c19f3ce6) in `automation-specifications`.
Needs PyYAML (6.0.3 is installed).

## Step 6 – Fix the paths to Vidit's machine

`fd-stack` hard-codes `/Users/viditbhatia/Development/ondc/automation-framework` in 6 files
(`build.sh`, `certify.sh`, `cert-chain.sh`, `seed.mjs`, `judge.mjs`, `backend-stub.mjs`).
All were replaced with this folder's path (local, uncommitted edits in the clone):
```bash
sed -i '' "s|/Users/viditbhatia/Development/ondc/automation-framework|$PWD|g" \
  fd-stack/{backend-stub.mjs,seed.mjs,certify.sh,cert-chain.sh,judge.mjs,build.sh}
```

## Step 7 – Install the host-side pieces

```bash
(cd automation-fd-contract && npm ci && npm run build)   # the contract engine
(cd fd-harness && npm ci && npm run build)               # the NP under test + registry stub
```
The mock playground's committed `package.json` points the engine at `file:../../fd-workbench/automation-fd-contract`
(Vidit keeps these repos in a separate folder). Here it's `file:../automation-fd-contract`, so that one line was
changed **locally** and `npm install` run. `seed.mjs`, `judge.mjs` and `backend-stub.mjs` load modules from the
playground's `node_modules`. The Docker image is not affected: `build.sh` packs the engine into the image itself.

## Step 8 – Keys and local TLS (both git-ignored in fd-stack)

Signing keys, made with the harness's own keygen:
```bash
cd fd-harness && node dist/src/cli.js keygen --keys ../fd-stack/keys \
  --investor-id investor.harness.fd.local --investor-url https://host.docker.internal:4443 \
  --issuer-id issuer.harness.fd.local --issuer-url https://host.docker.internal:4444/fd/issuer \
  --workbench-id workbench.fd.local --workbench-url https://localhost:17443/api-service/ONDC:FIS14:FD/0.1.4
```
Writes `investor-app.json`, `issuer.json`, `workbench.json`, `registry.json` (what the stub serves) and
`workbench.env` (the workbench's signing identity, loaded by the `api` container).
The IDs and URLs are the ones `e2e.sh`, `e2e-issuer.sh` and `certify.sh` use.

A local certificate authority and a server certificate for `localhost`, `host.docker.internal` and 127.0.0.1
(`tls-proxy.mjs` serves `server.key`/`server.pem`; the `api` container trusts `ca.pem`):
```bash
cd fd-stack/tls
openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=fd-stack local CA" -keyout ca.key -out ca.pem
openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout server.key -out server.csr
# san.ext: subjectAltName=DNS:localhost,DNS:host.docker.internal,IP:127.0.0.1 (+ serverAuth)
openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 825 -extfile san.ext -out server.pem
openssl verify -CAfile ca.pem server.pem     # server.pem: OK
```
These are test-only keys for this local stack. Don't reuse or commit them.

## Step 9 – Build the Docker images

```bash
cd fd-stack && ./build.sh            # api, mock, recorder
```
- `api` → `pwb-fd-api:dev` (2.26 GB): built OK. Generates the API service from `draft-FIS14FD-0.1.4` with
  `local-tooling` and the FD plugins, then builds on the pinned ONIX image. Slowest step. Log: `fd-stack/.build/api-build.log`.
- `mock` **failed** the first time: `build.sh` runs `git archive feat/fd-workbench` inside the submodules, but
  submodules check out a detached commit, not a branch with that name.
  **Fix:** a local branch `feat/fd-workbench` at the pinned commit in each submodule it archives:
  ```bash
  for s in automation-mock-playground-service automation-recorder-service automation-db; do
    git -C $s branch -f feat/fd-workbench HEAD
  done
  ./build.sh mock recorder
  ```
  Status: **all three images built** (`pwb-fd-api:dev`, `pwb-fd-mock:dev`, `pwb-fd-recorder:dev`).

Note: `pwb-fd-mock:dev` and `pwb-fd-recorder:dev` images from 3–4 weeks ago already existed on this machine
before this setup. The rebuild replaces them.

## Step 10 – First proof: `e2e.sh`

**Blocked on a port clash (2026-12-14).** Port 18088, the registry stub's port, is already held by another
registry stub: `node dist/src/cli.js registry --keys keys --port 18088`, started 14:58 today from
`~/Documents/fd-protocol-beckn-final/fd-workbench/fd-harness` (a separate FD setup outside this folder,
serving its own keys). `e2e.sh` only starts its own stub if 18088 is free, so it would use that one, whose keys
don't match `fd-stack/keys/`, and signatures would fail. The normal local stack is also running, including an
`api-ondcfis14fd-0-1-4` container.

**Fix (user's call):** stopped only that registry process (`kill 42244`). No Docker container held a port this
stack needs, so the normal local stack was left running. To restart the other setup's registry:
`cd ~/Documents/fd-protocol-beckn-final/fd-workbench/fd-harness && node dist/src/cli.js registry --keys keys --port 18088`.

```bash
cd fd-stack && mkdir -p reports && ./e2e.sh all      # full log: fd-stack/reports/e2e-run.log
```

**Result: PASS, exit 0.**

| Part | Result |
|---|---|
| Booking journey (13 steps: consent → quote → create → eligibility → party → KYC → account → nominee → confirm → payment → booked → read-back) | PASS: 16 rows incl. callbacks/webhooks, report `reports/journey.json` |
| Negative edge checks (no signature, signature without request-target, forged cookie, path/body mismatch, wrong originator, expired ttl, "[object Object]" signature, tampered body) | 8/8 PASS: each refused with a 200 NACK and the named `FD-PWB-00xx` code |
| Replay (same message id twice → identical answer, callback re-sent; different body → `FD-PWB-0004` MESSAGE_ID_REUSED) | PASS |
| Injected `X-Pwb-*` headers stripped | PASS |

**Left running after the test:** the `pwb-fd` Docker project (redis, recorder, api, mock), our registry stub on
18088 and the TLS proxy on 4443 (both `node`, started by `e2e.sh`). To stop them all:
```bash
cd fd-stack && docker compose down
pkill -f "cli.js registry --keys .*fd-stack/keys"; pkill -f "tls-proxy.mjs 4443"
```

## Next runs (from fd-stack/README.md)

| Script | What it proves |
|---|---|
| `./e2e-issuer.sh` | the harness **issuer** under test; the workbench plays the investor app |
| `./e2e-m6.sh` | 7 adversarial scenarios, each against a correct and a deliberately broken harness |
| `./e2e-gaps.sh` | cancellation, refunds, action required, state changes, consent withdrawal |
| `./certify.sh` / `ROLE=issuer ./certify.sh` | every plan flow in one session, judged by the report service → certificate and go-live (needs `./build.sh db`) |

`./e2e.sh` runs the harness **investor app** against the workbench playing the issuer:
starts the registry stub (18088) and `docker compose up`, waits for the API (17039) and the mock (13000),
starts the TLS proxy (4443 → 4100), then runs the 13-step booking journey and the negative checks
(bad signature, expired ttl, tampered body, replay …). Reports go to `fd-stack/reports/`.

---

## Step 11 – The full workbench from this folder (`fd-full/`, local only)

fd-stack runs only api/mock/recorder/redis. The full workbench (UI, ui-backend, config-service, db-service,
report-service, nginx `api-gateway`, …) is built from this folder with three local files in `fd-full/`
(listed in `.git/info/exclude`):

| File | What it does |
|---|---|
| `fd-full/build.sh images` | builds 3 images with unpublished FD code vendored in: `fd-full-mock:dev` (playground + engine, fd-stack's recipe), `fd-full-report:dev` (report-service + engine, Node 20, lock file kept), `fd-full-db:dev` (db-service + the local FD `@ondc/build-tools`) |
| `fd-full/build.sh api` | `scripts/build-api-service.sh draft-FIS14FD-0.1.4` with `PWB_TOOLING_DIR`, `SPECS_LOCAL`, `PLUGINS_GIT/REF` (as LOCAL_SETUP.md says); writes `api-service/`, `docker-compose.api.yml`, pushes the spec to db-service |
| `fd-full/docker-compose.fd.yml`, `docker-compose.fd-api.yml` | FD settings: the three images, workbench identity from `fd-stack/keys/workbench.env`, registry stub, internal key, CA, `CONFIG_SERVICE_URL` for report-service |
| `fd-full/up.sh [svc…] [--no-build]` | `docker compose` with all four files |
| `fd-full/run-journey.sh [flow]` | ui-backend `POST /sessions` + `POST /flow/new`, then the harness investor journey through `localhost:3032` |

Order: `./fd-full/build.sh images` → `./fd-full/up.sh` → `./fd-full/build.sh api` (needs db-service up) →
`./fd-full/up.sh` again → `./fd-full/run-journey.sh`. Logs and the report: `fd-full/logs/`.

Before this, the containers of another folder's stack (`~/Documents/fd-protocol-beckn-final/automation-framework`,
18 containers with the same names and ports) were removed on request (2026-12-14); its images, volumes and files
were not touched.

Changes to tracked files: `build-api-service.sh` rewrote `API_SVC` in root `.env`
(`http://host.docker.internal:3032/api-service` → `http://api-service:80/api-service`; old copy in
`fd-full/.env.before-api-build`).

**Result (2026-12-14):** `fd_booking` through the full workbench, session made by ui-backend: journey PASS
(13 steps), report-service verdict PASS, 0 findings.

Three things found on the way:
1. **db-service drops the FD route table.** Its `@ondc/build-tools` is the released 0.0.32, which has no FD
   code (the FD build uses the same version number), so `meta.fdRoutes` is never stored and config-service
   answers "No FD route table". Fixed locally by `fd-full-db:dev`. Needs build-tools published (and automation-db's
   dependency bumped) before release.
2. **Behind nginx, the API service's call to the mock is canceled** (`Async request failed … context canceled`,
   every call; 0 in fd-stack, where the harness talks to the API directly with keep-alive). ONIX sends the
   ACK, then calls the mock on the incoming request's context; nginx's default `Connection: close` ends that
   connection as soon as it has the ACK, which cancels the call: `eligibility_check` never reached the mock.
   Worked around locally in the generated, git-ignored `api-service/nginx/default.conf` (an `upstream` with
   `keepalive` + `proxy_set_header Connection ""`; the generated original is `fd-full/nginx-default.conf.generated`;
   `build-api-service.sh` overwrites it). **Worth raising with Vidit:** a deployment behind nginx would hit it too;
   the real fix is an async call that doesn't use the request's context.
3. report-service reads `CONFIG_SERVICE_URL` (other services get `CONFIG_SERVICE`/`CONFIG_SVC`), without which
   the FD judge has no route table and every run FAILs.

## Docs built from this setup

Working folder `fd-docs/` (excluded from git like the clones): `sources/prs/` holds the 12 PR descriptions;
each page has its own folder and is published as a private claude.ai artifact.

| Page | Source | Link |
|---|---|---|
| FD in the workbench (architecture) | `fd-docs/architecture/index.html`, built by `python3 fd-docs/architecture/build_page.py` (one-shot restructure; diagram code in comp_map.py, modules_mock.py, inside_diagrams.py, build_trace.py). Previous long version: `fd-docs/architecture/index-full-v5.html`. Trace logs: `fd-stack/reports/trace-*.log` | https://claude.ai/artifact/Ufxmumdc8gXzwNMB74wgkW (version 1797275505-1e10, page is public) |
| FD vs Beckn on the workbench | `fd-docs/compare/index.html`, built by `python3 fd-docs/compare/build.py` (theme shared via `fd-docs/shared.py`) | https://claude.ai/artifact/EG9KHUXcsesMUDQ3tfCpd9 (version 1797275507-0e73, private) |
| FD workbench scope so far | `fd-docs/scope/index.html`, built by `python3 fd-docs/scope/build.py` (PR data from GitHub, 15 Dec 2026); its "All FD code" section comes from `fd-docs/code-map/codemap.py` (file lists in `prs.json` and `repos.json`) | https://claude.ai/artifact/1GMvDhnz6yEPcV5bs7dRnC (version 1797304812-d041, private) |
| FD on the workbench: build plan | `fd-docs/plan/index.html`, built by `python3 fd-docs/plan/build.py` (sections in `arch.py`, `anim.py`, `gen.py`, `storage.py`; explorer data `gen-presets.json` = the archived generator run on its 4 presets; `gen.py` reads the archived pack from `archived/fd-plan/pack`, an extract of tag `archive/fd-plan`) | https://claude.ai/artifact/FfqFaLdoZ5d9CLPwyoUZhx (version 1797310308-c4ac, private) |

## Every local change made (to undo or review)

Fixes for FD gaps, with the real fix each needs: see `FD-LOCAL-FIXES.md` (kept up to date).

| Where | Change | Committed? |
|---|---|---|
| automation-framework | branch `feat/fd-workbench`; `.git/info/exclude` lists the 6 folders; `FD-SETUP.md` | no (exclude is local; this file is untracked) |
| automation-specifications | local branch `draft-FIS14FD-0.1.4` (c19f3ce6), worktree at `local-tooling/spec-worktree` | local commit only, **never push** |
| mock-playground, recorder, db | local branch `feat/fd-workbench` at the pinned commit | no new commits |
| automation-mock-playground-service | `package.json` + `package-lock.json`: engine path `file:../automation-fd-contract` | no (local edit) |
| fd-stack | 6 files: Vidit's path → this folder; `keys/`, `tls/` generated (git-ignored) | no (local edits) |
| fd-protocol | switched to `feat/fd-workbench` | no change |
| automation-fd-contract, fd-harness, local-tooling/src/* | `npm ci` + build (node_modules, dist) | no |

## Open questions for Vidit

1. How was his `local-tooling` made? Ours is rebuilt from the three PR branches (Step 4); confirm it matches.
2. Should `fd-stack` read the framework path from an env var, instead of the hard-coded path?
3. The playground's `package.json` points at `../../fd-workbench/automation-fd-contract`, a path specific to his machine.
4. `build.sh` needs local `feat/fd-workbench` branches in the submodules (Step 9); worth documenting.
