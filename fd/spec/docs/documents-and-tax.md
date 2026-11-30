---
title: Documents and Tax
sidebar_position: 15
description: The FD receipt as a retrievable artefact, and the tax position as a typed object.
---

# Documents and Tax

## The receipt is a document, not a screen

The FD receipt is issued as a
[`Document`](./api/schemas/document.schema.mdx) — retrievable, verifiable, downloadable —
**in addition to** the structured deposit fields.

Structured fields alone give the investor nothing to save or produce as evidence. A
deposit an investor cannot prove they hold is a deposit they will ring a call centre
about, so the receipt is a document they can download, keep and present.

## Inline or by reference

A document travels **inline** — `isDataInline: true`, base64 `data` — only while the whole
message carrying it stays within **8 MiB (8,388,608 bytes)**, request or response. That is the
ONDC gateway's limit in its default configuration: it refuses a larger request with HTTP `413`.
Base64 adds a third, so a file over about 6 MiB never fits inline, and several documents in one
message share the limit.

Anything larger goes **by reference** — `isDataInline: false`, a time-limited `url` and its
`urlExpiresAt`. `hash` is taken the same way either way, so the recipient verifies what it
received.

## Document types

| Supported today | |
|---|---|
| `FD_RECEIPT` | Issued on booking, and re-issued for the remainder after a partial withdrawal |
| `INTEREST_CERTIFICATE` | |
| `TDS_CERTIFICATE` | |
| `CLOSURE_STATEMENT` | On maturity or premature withdrawal |
| `PARTIAL_WITHDRAWAL_STATEMENT` | On each partial withdrawal |
| `TAX_DECLARATION` | |
| `PAN` `AADHAAR_MASKED` `PASSPORT` `ADDRESS_PROOF` `PHOTOGRAPH` `SIGNATURE` | Identity artefacts |
| `FATCA_CRS_DECLARATION` | |

Not yet supported: `TAX_SAVER_CERTIFICATE` · `LIEN_LETTER` · `CLAIM_SETTLEMENT_STATEMENT` ·
`AUTHORITY_ARTEFACT`

Read them with [`document_list`](./api/list-deposit-documents.api.mdx) and
[`document_read`](./api/read-document.api.mdx). Document generation has
a **2 business day** SLA.

## Tax is typed

[`TaxProfile`](./api/schemas/tax-profile.schema.mdx) is a typed object —
applicable TDS rate, threshold, financial-year-to-date deduction, active declaration —
**not a free-text string**.

A `TDS_DEDUCTED` lifecycle event is emitted on each deduction, so the
investor learns of it **when it happens** rather than at year end.

## Declarations flow the right way

The self-declaration for non-deduction is modelled as an
**investor → issuer declaration** — its actual direction — with:

- submission timing relative to the first interest credit
- validity period
- per-financial-year scope
- acceptance, or a **coded** rejection
- the effect on TDS

It is submitted as a `ServicingRequest` with
`requestType: TAX_DECLARATION_SUBMIT`. A declaration has a state machine, an SLA and
an acknowledgement, which is exactly what `ServicingRequest` already is — so it runs
through servicing rather than through a surface of its own. One state machine, not two.
