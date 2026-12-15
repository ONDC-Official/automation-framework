---
description: Run the checks an FD pull request must pass before review
---
Prepare the current change for an FD PR. Report each item as pass / fail / not run, with the command and output tail.

1. **Track rules** (`docs/fd/DEVELOPMENT-PLAN.md`): the branch is `feat/fd-flowgen-<area>` (never `feat/fd-workbench`); the diff touches Vidit's files only at the hook points listed there; any change to an interface matches `docs/fd/SEAM-CONTRACT.md` (else stop: the contract needs both owners).
2. **Beckn isolation**: every new code path in a shared service is behind `isFdDomain(...)` or an FD-only route/key; a unit test shows a Beckn domain takes the unchanged path.
3. **Beckn baseline**: the golden diff from `automation-specifications/tooling/golden/golden.sh` (see its README) shows 0 differences; for Go plugin changes, the 48 plugin scenarios are identical.
4. **Tests of the repo touched** (`npm test` / `go test ./...`), and for the generator: golden flows unchanged (or the diff is shown for sign-off), machine checks on random declarations pass.
5. **Docs**: decisions logged in `docs/fd/DECISIONS.md`; local workarounds in `FD-LOCAL-FIXES.md`; the POC task ticked only if its Done line holds.
6. Draft the PR: base = Vidit's branch while his PR is open (stacked), else `main`; title prefixed with the O-number; body lists hook points touched and the evidence above.

Do not push or open the PR without asking. $ARGUMENTS
