# Upstream fixtures

Data exported from the FD protocol repository (`fd-protocol`) by
`tools/upstream-import/export_corpus.py`. **Not normative — the pinned spec is.** These files
exist so the workbench's generated contract can be checked against tools it shares no code
with.

| File | From | Used by |
|---|---|---|
| `negatives.json` | `spec/validate_examples.py` — 69 must-fail payloads, each built: target schema, the valid base, the defective instance, the expected keyword and field | `tools/generate/test/upstream.test.ts`: the schema bundle must reject each for the same reason |
| `figures.json` | `spec/example_figures.py` — the reference computation's 134 money figures | the same test (each equals the pinned spec's example); the P1 interest engine's golden vectors |
| `inventory.csv` | `spec/generated/fd-action-inventory.csv`, verbatim | the route table must agree with it field by field |
| `prd.json` | `fd-prd-v3.md` — 178 requirements, 14 design principles, 81 use cases | the traceability matrix |
| `scenarios.json` | `docs-site/docs/getting-started/testing.md` — 60 certification scenarios | the traceability matrix; the P5 scenario catalogue |
| `PROVENANCE.json` | — | the SHA-256 of every source read, and the pinned spec it applies to |

Only data is copied. The exporter runs the protocol repository's validator and figure script
to build the fixtures and refuses to export a case that does not behave upstream as it
claims. Nothing is written inside the protocol repository.

## Refreshing

When the pinned spec changes, the generator refuses these fixtures until they are re-exported
for it (`appliesToSpecSha256`). From `fd/`, with PyYAML and `jsonschema>=4.18` available:

```bash
python3 -I tools/upstream-import/export_corpus.py \
  --protocol <path to fd-protocol> --out upstream --pinned-spec spec/ondc-fd-protocol.yaml
npm run generate && npm test
```
