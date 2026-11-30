# FD protocol source — one folder per domain

This folder **is** the specification. `spec/ondc-fd-protocol.yaml` is bundled from it by
`npm run spec:bundle` (`tools/spec-bundle/`) and carries a DO NOT EDIT banner; every tool, generator, docs build and
published link reads that bundle, so nothing downstream had to change.

## Layout

```
openapi.yaml            info, servers, tags, x-fd-action-groups, x-fd-roles, security
shared/
  components.yaml       securitySchemes, parameters, requestBodies, responses
  envelope.yaml         the frame: FdEnvelope, Correlation, TransactionMode, Ack
  common.yaml           typed value objects: Money, Tenure, Rate, Timestamp, Extensions…
  participant.yaml      ParticipantRole, Participant, capabilities, FieldConstraint
  errors.yaml           ErrorClass, RejectionReason, Error, ActionRequired
discovery/              paths · schemas (Scheme, RateCard, DiscoveryFilters…) · examples
quote/                  paths · schemas (BindingCondition, Quote) · examples
consent/                paths · schemas · examples
booking/                paths · webhooks · schemas (Party, KYC, Application) · examples
payment/                paths · webhooks · schemas (Account, PaymentInstruction, Refund) · examples
deposits/               paths · webhooks · schemas (Deposit, LifecycleEvent…) · examples
servicing/              paths · schemas · examples
documents/              paths · schemas
grievance/              paths · schemas · examples
```

A module folder holds any of `paths.yaml`, `webhooks.yaml`, `schemas.yaml` and
`examples.yaml`. Each is an ordinary YAML fragment with the same nesting as the bundle
(`paths:` at the top, `components:` → `schemas:` and so on), so a block moves between the
bundle and a fragment without re-indenting.

## Rules

- **`$ref`s stay document-absolute** — `'#/components/schemas/Money'`, never a relative file
  path. They resolve in the bundle; a fragment on its own is not a valid OpenAPI document.
- **A schema belongs to the domain that owns it.** Anything used by more than one domain,
  or by the envelope, lives in `shared/`.
- **Each key is defined once.** The bundler fails if two fragments define the same path,
  webhook, schema or example.
- **New module or file?** Add it to `MODULES` or `FILE_ORDER` in `tools/spec-bundle/src/bundle.ts`. The
  bundler fails on a folder or file it does not know, rather than leaving it out.

## After an edit

```
npm run spec:bundle     # rebuild spec/ondc-fd-protocol.yaml from this folder
# then update the pin (spec/ondc-fd-protocol.yaml.sha256) as spec/README.md says, and:
npm run generate        # routes, schemas, error catalogue, templates, traceability
npm run verify          # what CI runs: the bundle is fresh, the spec checks pass, generated files match, tests
```

Fragments are joined as text, so comments and formatting reach the bundle exactly as written.

(Imported from fd-protocol at commit `28394cb6`; there the same steps were `spec/bundle.py` and
`spec/check_generated.py`, and worked-payload checks lived in `spec/validate_examples.py`. Here the
worked and must-fail payloads are checked by `tools/generate/test/upstream.test.ts`.)
