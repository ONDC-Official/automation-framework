# Generated contract formats

Everything below is produced by `npm run generate` from the pinned spec
(`spec/ondc-fd-protocol.yaml`), the workbench error-code supplement and the upstream fixtures.
None of it is edited by hand; CI fails if a committed file differs from what the generator
writes (`npm run generate:check`). The generator refuses to run while `spec-check` reports an
error.

All files are JSON with keys sorted at every level, two-space indentation and a trailing
newline, so a regeneration is byte-identical and a spec change shows as a readable diff.

**Canonical JSON** — used for every hash below: keys sorted by UTF-16 code unit at every
level, arrays in order, no whitespace, scalars as `JSON.stringify` writes them. `undefined`
and non-finite numbers are refused.

## Route table — `packages/fd-routes/generated/routes.json`, format `fd-route-table/1`

```
{ format, spec: { version, sha256 }, tableHash, routes: Route[] }
```

`tableHash` = sha256 hex of canonical JSON of `routes`. `loadRouteTable` refuses a table whose
hash does not hold, or (when asked) one generated from another spec. Routes are in spec
document order: each operation, then its callback; webhooks last.

| Field | Meaning |
|---|---|
| `action` | `x-fd-action`; unique; what `context.action` carries |
| `kind` | `operation` · `callback` · `webhook` |
| `method` | `GET` or `POST` |
| `path` | Appended to the receiver's base URI. Operation: its spec path template. Callback and webhook: `/<action>` |
| `pathSource` | `spec` (operation path) · `callback` (the spec's `{$request.body#/context/bap_uri}/<action>`) · `changelog` (webhooks, which the YAML gives no path: CHANGELOG-v0.1.4 E-5 addresses callbacks and webhooks `{bap_uri}/on_<action>`, and the docs' Action Index sends `sla_escalation` to the issuer's `subscriber_url`) |
| `pathParams` | `{name}` parameters of `path`, in order |
| `sender`, `receiver` | `INVESTOR_APP` · `DEPOSIT_ISSUER` · `INDEX` (from `x-fd-caller` / `x-fd-callee`) |
| `base` | `bpp_uri` for anything the investor app sends, `bap_uri` for anything the issuer sends |
| `mode` | `SYNC` · `ASYNC_ACK_CALLBACK` · `WEBHOOK` |
| `actionGroup`, `phase` | `x-fd-action-group`, `x-fd-phase`; a callback takes its operation's |
| `versionGuard` | `x-fd-version-guard: application` |
| `callback` / `answers` | An ASYNC operation's callback action / a callback's operation action |
| `requestSchema` | Pointer into the schema bundle (`/actions/<action>/request`); `null` for a GET |
| `responseSchema` | `/actions/<action>/response` for a SYNC action; else `null` |
| `requirements`, `useCases` | `x-fd-requirements`, `x-fd-use-cases` |
| `sla`, `obligedParty`, `precondition` | `x-fd-sla`, `x-fd-obliged-party`, `x-fd-precondition`, verbatim, or `null` |

**No overlaps.** The generator refuses a table in which two routes with the same method and
receiver could match one concrete path, so matching needs no precedence rule.
`/deposits/query` and `/deposits/{depositId}` differ by method; `payment_instruct` and
`payment_read` share a path and differ by method.

## Schema bundle — `packages/fd-schemas/generated/schemas.json`, format `fd-schema-bundle/1`

One self-contained JSON Schema 2020-12 document, `$id` `urn:ondc:fd:schema-bundle`. Its format
id is in `bundleFormat`, not `format`, which at a schema's root is the string-format keyword:

- `$defs.<Name>` — every `components.schemas` entry, with each `#/components/schemas/X`
  reference rewritten to `#/$defs/X`. Any other reference inside a schema fails generation.
- `actions.<action>.request` — the request body schema (absent for a GET);
  `actions.<action>.response` — a SYNC action's `200` schema (business body or `NACK`).
- `gatewayNack` — the body of the gateway's `4XX`/`5XX`.

`bundleHash` = sha256 hex of canonical JSON of the bundle without `bundleHash`.

## Error catalogue — `packages/fd-errors/generated/errors.json`, format `fd-error-catalogue/1`

```
{ format, spec: { version, sha256 }, codes: [{ code, class, reason, name, retryable, meaning, source }] }
```

Sorted by code. `source` is `spec` for the spec's 24 codes and `workbench` for the
provisional codes in `spec/supplements/error-codes.yaml`: 23 **reason codes** (90xx), for the
RejectionReasons the spec gives no code, and 12 **transport codes** (91xx), for rejections the
spec requires — malformed, unsigned, expired `ttl`, replay with another body, too large — but
allocates neither a code nor a reason. A transport code has `reason: null`; `name` is the
reason, or the transport code's own label (`SIGNATURE_INVALID`).

## Templates — `packages/fd-templates/generated/templates.json`, format `fd-templates/1`

```
{ format, spec: { version, sha256 }, templates: { <action>: { request?: { body, source }, response?: { body, source } } } }
```

A body for every action: `request` for every POST (operations, callbacks, webhooks), `response`
for every SYNC operation's business answer. In order of preference a template is the action's
own worked example (`example:<Name>`); a worked example of the same shared body under another
action, with `context.action` and the envelope's mode, role and reply linkage set for this one
(`example:<Name> as <action> (from <action>)`); or assembled from the schema, re-using the
fullest valid sub-object the worked examples hold for each schema slot (`assembled`). Strings a
schema constrains by `pattern` and no harvested value covers take a fixed sample
(`PATTERN_SAMPLES`), each tested against its pattern. Every template validates against the
schema bundle, or generation fails. A harvested sub-object is cut down to the members its own
schema declares, so a constraint schema such as `FromInvestorApp`, which validates a whole body,
does not carry another action's `message` into this one; a test checks that no template carries a
message member its action does not declare. The playground personalises them per request; their
business figures are the examples', not computed.

## Traceability matrix — `traceability/matrix.json`, format `fd-traceability/1`

Items a test can cite with `@covers <id>`:

| Kind | Id | Source |
|---|---|---|
| `action` | `action:<x-fd-action>` | spec |
| `error` | `error:<code>` | spec or workbench |
| `requirement` | `requirement:FD-XXX-NN` | PRD v3.5 (via `upstream/prd.json`) |
| `principle` | `principle:DP-N` | PRD v3.5 |
| `useCase` | `useCase:UC-NN` | PRD v3.5 |
| `scenario` | `scenario:N` | the protocol docs' testing guide (via `upstream/scenarios.json`) |

`citedBy` lists the actions whose `x-fd-requirements` / `x-fd-use-cases` name the item. The
generator refuses a spec that cites an id the PRD does not define.

Coverage (`tools/trace`) comes from two sources. **Actions and error codes are measured**, not
claimed: run the tests with `FD_TRACE_DIR` set (`npm run test:trace`) and every exchange adds a line
to `<dir>/exchanges-<pid>.jsonl`, `{action, direction, conforming, codes}`, with no body, URL or
identifier. An action is covered by a conforming exchange of it (delivered, no deliberate fault,
nothing found wrong); an error code by being carried as a refusal (a NACK's `error`, or
`message.error`). A `@covers` tag for an action or error is refused. **Scenarios, requirements,
principles and use cases** are cited by `@covers <id>` tags, and an unknown tag fails the run.
`--floor tools/trace/floor.json` fails when any kind is covered less than the committed floor says
(raise it with `--update-floor`); `--require <kinds>` fails while any item of those kinds is
uncovered.
