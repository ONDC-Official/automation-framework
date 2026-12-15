---
description: Orient on FD-on-the-workbench work and show the next POC task
---
You are joining the FD (ONDC:FIS14:FD) POC on the Protocol Workbench.

1. Read `CLAUDE.md`, then `docs/fd/README.md`, `docs/fd/DEVELOPMENT-PLAN.md`, `docs/fd/SEAM-CONTRACT.md`, `docs/fd/POC.md` and `docs/fd/DECISIONS.md`.
2. Check the local setup against `FD-SETUP.md` without changing anything: which of `automation-beckn-plugins/`, `automation-fd-contract/`, `fd-harness/`, `fd-stack/`, `fd-protocol/`, `local-tooling/` exist; which branch each submodule is on (`git -C <dir> branch --show-current`, `git -C <dir> log --oneline -1`); whether the spec branch `draft-FIS14FD-0.1.4` exists locally in `automation-specifications`.
3. Report briefly: what is set up, what is missing (with the FD-SETUP.md step that fixes it), the first unticked task in `docs/fd/POC.md` with its Done line, and any open decision in `docs/fd/DECISIONS.md` that blocks it.

Do not commit, push or start containers. $ARGUMENTS
