# FD workbench

The standalone workbench for the ONDC fixed-deposit protocol (`ONDC:FIS14:FD`). It is built
only from the pinned spec in `spec/`; nothing in here is hand-copied from it.

## Layout

| Path | What |
|---|---|
| `spec/ondc-fd-protocol.yaml` | The FD spec, v0.1.4-draft. **Pinned**: `ondc-fd-protocol.yaml.sha256` holds its SHA-256, and every tool refuses a spec that does not match. Change the spec only together with its pin. |
| `spec/supplements/error-codes.yaml` | **Workbench supplement, not part of the spec.** Provisional codes (9xxx range) for the 23 RejectionReasons the spec gives no code. Checked by the same rules as the spec's catalogue (SUP-*); delete an entry when the spec allocates that reason a code. |
| `packages/fd-spec` | Loads the spec (strict YAML, pin check), resolves references, lists every action. |
| `tools/spec-check` | Checks the spec for internal consistency. |
| `reports/spec-check.md` | The latest check, generated. Do not edit. |

## Commands

```bash
npm ci
npm run spec:check   # writes reports/spec-check.{md,json}; exits 1 on any error
npm test             # every check rule is proven to fire on a broken copy of the spec
npm run typecheck
```

Node 24 or later runs the TypeScript sources directly; there is no build step.
