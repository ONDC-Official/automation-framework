# The FD spec (ONDC:FIS14:FD)

Everything that defines FD lives here, organised like a Beckn domain's `config/` folder, so working
on the protocol follows the same edit → build → load loop. Only the components that *run* the domain
are FD's own (the FD workbench); FD's build goes into the shared automation-db, and the config service
serves its flows to the website like any domain's.

```
index.yaml                 the domain: id, version, use cases, reporting, and where each part is
src/                       THE PROTOCOL, edited here: one folder per module (see src/README.md)
  openapi.yaml               info, servers, security, x-fd-*
  shared/ discovery/ quote/ consent/ booking/ payment/ deposits/ servicing/ documents/ grievance/
ondc-fd-protocol.yaml      GENERATED: the bundle of src/ (npm run spec:bundle). Never edit by hand.
ondc-fd-protocol.yaml.sha256   the pin every tool checks
attributes/                GENERATED (npm run fd:describe): every field of every action's message, with
                           required, an example, its description, who sends it, its type and allowed values
actions/index.yaml         GENERATED: which action may follow which (the flows' journeys + request → callback)
validations/index.yaml     GENERATED: FD's L1 rules in JVAL (each action's context, required fields,
                           allowed values, formats), run by the FD workbench on pasted payloads
supplements/error-codes.yaml   workbench error codes for refusals the spec gives no code (not part of the spec)
flows/
  index.yaml               the flows, in order
  FIXED DEPOSIT/<id>.yaml  one flow each (format below)
docs/                      developer documentation, published with the build
changelog/                 the protocol's changelogs
```

## A flow file

```yaml
meta:
  domain: ONDC:FIS14:FD
  version: 0.1.4
  flowId: fd_stale_version          # = the file name and the id in flows/index.yaml
  usecase: FIXED DEPOSIT
  description: "Scenario 34, confirm against a stale version (issuer under test): …"
  underTest: [DEPOSIT_ISSUER]       # INVESTOR_APP and/or DEPOSIT_ISSUER: which sessions load it
  tags: [WORKBENCH, REFUSAL]        # exactly one group: CORE, EXCEPTION, REFUSAL, FAULT, TIME or SLA
steps:
  - api: consent_grant              # an FD action (operation, callback or webhook)
    description: Grant consent
  - api: application_confirm
    description: application_confirm decided against an older applicationVersion
    scenario: { staleVersion: true } # what this step does differently (below)
```

The build works out each step's id (`<action>_<n>`), owner (who sends it, from the route table) and,
for a callback, the request it answers. A session of role BAP (investor app) loads the flows whose
`underTest` has `INVESTOR_APP`; BPP (issuer), those with `DEPOSIT_ISSUER`.

Directives (`scenario`), the vocabulary of fd-protocol's converter. The FD workbench reads them
from the build in automation-db; a flow that asks for something it cannot play is refused.

| Directive | On | Means | Checked on the participant's answer (L2) |
|---|---|---|---|
| `retry: true` | a request | sent again with the same message_id and bytes (a replay) | |
| `staleVersion: true` | a request | decided against an older applicationVersion | refused with FD-PROTOCOL-0011, carrying the current version |
| `wrongDigest: true` | a request | echoes the replaced quote's termsDigest | refused with FD-PRODUCT-0011 |
| `mutate: ['$.path="value"']` | any | the message changed at that path, before signing | |
| `expectError: FD-…` | any | the step must carry that error code | the answer carries exactly that code (FD-PROTOCOL-0012 also names the field) |
| `deliveries: N` | a webhook | delivered N times concurrently, same message_id and bytes | |
| `staleSnapshot: true` | a callback | arrives late, with the older snapshot | |
| `userInputs: {…}` | any | `requote`, `isCorrection`, `state`, `refundState`, `purpose` | a webhook states the `state` / `refundState` named |
| `expect: ['$.path = <json>', '$.path present', '$.path absent']` | any | a declared check, no code needed | the participant's message: the path equals the value / is there / is not |
| `termsMatchQuote: true` | any | the message must carry the quote's terms hash | a quote or quoteDigest is there (and matches, as always) |

Always checked, on every step (protocol rules, so no flow has to ask): a request with no expected
refusal is not refused; a quote hashes to its own termsDigest and every quoteDigest a message echoes
(message, application, deposit) is its quote's termsDigest; a replayed request (`retry`) gets the
original answer unchanged. A failed check makes the step ERROR on the
website's flow screen (`apps/fd-workbench/src/validations/l2/judge.ts`).

**The generated parts** describe the protocol the way every domain's build does, so the website's
Developer Guide and Protocol Playground show FD's fields, action graph and rules like any domain's.
They come from the protocol (`src/`) and the flows; `npm run verify` fails if they are stale. To
change one, change the protocol or a flow and run `npm run fd:describe`. The action graph is the
journeys the flows describe: FD is state-driven, so the issuer's state rules, not this graph, decide
what is allowed. A GET read has no body: its attributes are its answer, and it has no L1 rules.

## Working on it

```bash
# the protocol
edit src/…                    then: npm run spec:bundle, update the pin (below), npm run generate,
                              npm run fd:describe
# flows or docs
edit flows/… or docs/…        (a flow changes the action graph: npm run fd:describe)
npm run fd:build              # check every flow against the route table, write build/ONDC-FIS14-FD-<version>.yaml
FD_DB_KEY=<key> npm run fd:load   # load it into automation-db (FD_DB_URL, default http://localhost:5001)
npm run verify                # what CI runs
```

**Updating the pin** after a protocol change: write the new bundle's SHA-256 into
`ondc-fd-protocol.yaml.sha256` and into `appliesToSpecSha256` in `supplements/error-codes.yaml`,
re-export `../upstream/` if the protocol's own corpus changed, then `npm run generate` and `npm test`.

## Where it came from

`src/`, `docs/` and `changelog/` were imported from fd-protocol (`vidit-bhatia/fd-protocol`) at commit
`28394cb6`; the bundle of the imported `src/` is byte for byte the spec pinned before the import
(`tools/spec-bundle/test`). The 13 flows come from that project's workbench converter (PR #7,
`spec/to_pwb.py`), as built into automation-db; two directives the converter left out because it marked
only the workbench's side were added for the participant's side (`fd_quote_expired` `quote_request_2`
requote, `fd_document_rejected` `party_submit_2` isCorrection).
