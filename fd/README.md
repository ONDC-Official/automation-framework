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
| `packages/fd-errors` | The generated error catalogue, with lookup by code, by reason and by transport name. |
| `packages/fd-templates` | A generated, schema-valid body for every action, for the playground. |
| `packages/fd-wire` | ONDC signing (Ed25519 + BLAKE-512), byte-identical to ONDC's official SDK, and message time. |
| `packages/fd-edge` | Serves every FD action at its spec path; checks signature, schema, context and idempotency; sends signed callbacks, webhooks and requests; keeps the evidence log. |
| `packages/fd-engine` | The normative interest computation, withdrawal figures and the quote's `termsDigest`, in exact arithmetic. See `packages/fd-engine/README.md`. |
| `packages/fd-simulator` | Plays the workbench's side of an exchange. The workbench issuer (`IssuerModel`) answers from the engine; everything else from the templates. |
| `apps/playground` | The FD playground: see below. |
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

## Playground

The workbench as **deposit issuer**, **index** and **investor app** on one HTTPS origin, with a
Registry stub and a console. Point your app at it and it answers as the counterparty.

```bash
npm run playground                 # https://localhost:7443 — console at /
npm run playground:demo            # a built-in demo participant runs 23 checks against a fresh playground
npm run playground:keygen          # a key pair for your app, as the Registry takes it
npm run playground:sign -- --key <privateKey> --subscriber <id> --ukid <k> --body body.json
```

| What | Where |
|---|---|
| Workbench as issuer (your app is an investor app) | `https://localhost:7443/fd/v0.1/issuer` — subscriber `issuer.fd-workbench.local` |
| Workbench as index | `https://localhost:7443/fd/v0.1/index` — `index.fd-workbench.local` |
| Workbench as investor app (your app is an issuer) | `https://localhost:7443/fd/v0.1/investor-app` — `investor-app.fd-workbench.local` |
| Registry lookup | `POST https://localhost:7443/registry/v2.0/lookup` with `{subscriber_id, ukId}` |
| Console and control API | `https://localhost:7443/` and `/control/*` |

1. **Register your app** in the console (or `POST /control/participants`): its role,
   `subscriber_id`, `ukId`, signing public key and `subscriber_url` (its `https://…/fd/v0.1` base).
   Workbench keys are in `/control/info` and in the Registry lookup.
2. **Call the workbench** at the spec's paths, signed as ONDC signs. A SYNC action is answered in
   the `200` body; an ASYNC action gets `202` with an `ACK`, then a signed callback at
   `{bap_uri}/on_<action>`. Every rejection is a `NACK` with a catalogued code: signature,
   schema (with `fieldPath`), action/path mismatch, expired `ttl`, wrong recipient or sender,
   `message_id` reused with another body, unknown signer, body over 8 MiB.
3. **Or have the workbench call you** from the console: a request to your issuer, or a webhook
   to your investor app. Its answer is checked against the spec.
4. **Watch** every exchange in the console, with what the workbench found wrong; the evidence is
   also appended to `.playground/evidence.jsonl`.

A repeated `message_id` with the same body gets the original response, concurrent duplicates
included. The playground serves HTTPS with a self-signed certificate (`.playground/tls/`),
because the spec requires `https://` URIs, and accepts self-signed certificates when it calls
you. Control endpoints are unauthenticated and bound to 127.0.0.1: it is a local tool.

**What the workbench issuer computes.** Calls to the workbench as issuer are answered by the
engine, not copied from the examples:

- `quote_request`: a binding quote priced from the issuer's rate card
  (`packages/fd-simulator/fixtures/rate-card.source.json`, workbench data), with its
  `termsDigest` and the issuer's signature over the digest bytes.
- `application_create` and every version-guarded action: an application ledger. A request
  decided against another version gets `FD-PROTOCOL-0011`, a wrong `quoteDigest`
  `FD-PRODUCT-0011`, terms or an established identifier that differ from the quote's
  `FD-PROTOCOL-0012`; a refused request changes nothing.
- `payment_instruct`: the payment is realised, then the deposit is booked
  (`on_payment_status`, then `on_deposit_booked`) at the quoted maturity amount.
- `deposit_read`, `deposit_accrual_read`, `servicing_request_preview`: computed. The worked
  journey's deposit `FD-EXBANK-0000912233` is pre-loaded, so the spec's preview examples come
  back exactly.

The index serves the same issuer's scheme and rate card. Where the spec leaves an issuer's choice
open, the playground's choice is named (P-1 to P-7 in `packages/fd-engine/README.md`).

**What it is not, yet.** Withdrawals are previewed but not executed
(`servicing_request_create` still answers from the templates), and refunds, lifecycle events,
VKYC sequencing and eligibility outcomes are not modelled. An application the playground does not
know (one made before a restart) is answered from the templates. Answers sent by the workbench as
investor app are the spec's examples, personalised and schema-valid.
