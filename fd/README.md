# FD workbench

The standalone workbench for the ONDC fixed-deposit protocol (`ONDC:FIS14:FD`). It is built
only from the pinned spec in `spec/`; nothing in here is hand-copied from it.

## Layout

| Path | What |
|---|---|
| `spec/ondc-fd-protocol.yaml` | The FD spec, v0.1.4-draft. **Pinned**: `ondc-fd-protocol.yaml.sha256` holds its SHA-256, and every tool refuses a spec that does not match. Change the spec only together with its pin. |
| `spec/supplements/error-codes.yaml` | **Workbench supplement, not part of the spec.** Provisional codes (9xxx range) for the 23 RejectionReasons the spec gives no code. Checked by the same rules as the spec's catalogue (SUP-*); delete an entry when the spec allocates that reason a code. |
| `upstream/` | Data exported from the FD protocol repository, for cross-checking only. See `upstream/README.md`. |
| `packages/fd-spec` | Loads the spec (strict YAML, pin check), resolves references, lists every action. |
| `packages/fd-routes` | The generated route table, its integrity check and a path matcher. |
| `packages/fd-schemas` | The generated schema bundle and a validator for FD bodies. |
| `packages/fd-errors` | The generated error catalogue, with lookup by code and by reason. |
| `traceability/matrix.json` | Generated: every action, error code, PRD requirement, design principle, use case and certification scenario. |
| `tools/spec-check` | Checks the spec for internal consistency. |
| `tools/generate` | Writes everything under `generated/` and `traceability/`. Refuses while the spec check has an error. |
| `tools/trace` | Reports which traceability items tests cover (`@covers <id>`). |
| `tools/upstream-import` | Exports the protocol repository's corpus into `upstream/`. |
| `reports/` | Generated reports. Do not edit. |

Formats of everything generated: `FORMAT.md`.

## Commands

```bash
npm ci
npm run spec:check      # writes reports/spec-check.{md,json}; exits 1 on any error
npm run generate        # regenerates the route table, schema bundle, error catalogue, matrix
npm run generate:check  # fails if a committed generated file is stale
npm test
npm run trace           # traceability coverage; --require <kinds> to enforce
npm run typecheck
npm run verify          # typecheck, spec check, generate:check and tests, as CI runs them
```

Node 24 or later runs the TypeScript sources directly; there is no build step.
