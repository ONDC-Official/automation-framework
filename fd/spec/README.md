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
  tags: [WORKBENCH]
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

Directives (`scenario`), the vocabulary of fd-protocol's converter:

| Directive | On | Means |
|---|---|---|
| `retry: true` | a request | sent again with the same message_id and bytes (a replay) |
| `staleVersion: true` | a request | decided against an older applicationVersion |
| `wrongDigest: true` | a request | echoes the replaced quote's termsDigest |
| `mutate: ['$.path="value"']` | any | the message changed at that path |
| `expectError: FD-…` | any | the step must carry that error code |
| `deliveries: N` | a webhook | delivered N times concurrently, same message_id and bytes |
| `staleSnapshot: true` | a callback | arrives late, with the older snapshot |
| `userInputs: {…}` | any | `requote`, `isCorrection`, `state`, `refundState`, `purpose` |

## Working on it

```bash
# the protocol
edit src/…                    then: npm run spec:bundle, update the pin (below), npm run generate
# flows or docs
edit flows/… or docs/…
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
