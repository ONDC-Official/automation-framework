# ONDC FD Protocol — v0.1.1-draft

**Base:** v0.1.0-draft · **Date:** 19 September 2026 · **Status:** draft for review

Surface: **35 request actions · 15 paired callbacks · 8 webhooks · 106 typed schemas.**
Down from 41 / 16 / 8 in v0.1.0.

> **Note on numbering.** This is a patch on v0.1.0, not a successor to the v0.2.0 built in a
> separate session. Those are two independent branches off the same base. v0.1.1 keeps the
> v0.1.0 journey intact — `eligibility.check`, `application.resume`, `nominee.register` and
> `funding-account` all remain separate actions — and applies only the five changes below.
> v0.2.0 additionally fused several of those. The two need reconciling before either is frozen.

---

## 1. Catalog publication surface removed

Deleted: `catalog.scheme.publish`, `catalog.scheme.withdraw`, `catalog.ratecard.publish`,
`catalog.capability.publish`, and the `Catalog` tag. Two worked payloads
(`PublishSchemeRequest`, `PublishRateCardRequest`) went with them.

**The read side is untouched**, and deliberately so. `discovery.schemes.query`,
`discovery.scheme.read`, `discovery.ratecard.read` and `discovery.capability.read` all remain,
because they are discovery actions rather than catalog ones. The useful consequence is that
`Scheme`, `RateCard` and `Participant` all stay referenced — **the document has no orphaned
schemas and no orphaned examples at all.**

**What this defers.** No issuer can onboard a product or publish a rate card through the
protocol. The index has to be populated some other way. Recorded as **D-15** with three
options in order of preference:

- **(a)** Extend the ONDC Registry subscriber record to carry an FD capability block. Cleanest,
  and it puts participant identity, keys and capability in one place. A change to shared
  infrastructure ONDC must agree — the same class of ask as D-13.
- **(b)** An FD index publication API. This is what v0.1.0 had.
- **(c)** Out-of-band publication, index populated operationally.

Worth stating the equivalence plainly: **(c) is where OCEN 4.0 sits today** — product creation
and network formation are portal operations, and the APIs are read-only registry lookups.
OCEN's own documentation names portal-only onboarding as a scale bottleneck, and FD-GOV-02 says
registry operations are API-first from day one *even if operated through a portal initially*.
So (c) is the status quo, not a destination.

## 2. `/discovery/changes` removed

The incremental change feed with its `since` watermark is gone. Catalog refresh is therefore
undefined alongside D-15, and the two should be settled together: a publication contract with
no change feed makes every investor app re-pull whole catalogs on a weekly repricing cadence,
which is the cost FD-NFR-06 exists to avoid.

## 3. Issuer-scoped KYC status read — added

`POST /issuers/{issuerSubscriberId}/kyc-status` → `kyc.status.read`, synchronous, P95 ≤ 2s,
consent-gated on a `GRANTED` consent with purpose `KYC` or `ELIGIBILITY_CHECK` naming that
issuer.

Added exactly as specified, with **one clause changed**: the supplied text described the
consent gate as "the same terms as the eligibility check folded into `quote.request`". That
fusion is a v0.2.0 change and does not exist on this branch — `eligibility.check` is still its
own action here — so the clause now reads "the same terms as `eligibility.check`". Nothing else
was altered, and the "New in 0.2.0" marker became "New in 0.1.1".

Three supporting shapes had to be added, since v0.1.0 did not have them:

- **`KycStanding`** — the response object. An investor's KYC position with one issuer,
  independent of any application.
- **`KycWaiverRule`** — the conditions under which an issuer waives the video KYC leg.
  Required because the operation's `vkycRequired` is specified as being evaluated against
  "the scheme's declared `kycWaiverRule`", and v0.1.0 had no such field.
- **`SchemeCapabilities.kycWaiverRule`** — where that rule is declared.

Without the waiver rule the operation would have answered `vkycRequired` from a field that did
not exist. With it, the VKYC rule becomes declared rather than discovered — which is DP-5
applied to the one dimension the investor actually feels.

## 4. Typed servicing preview — replaces the closure preview

`POST /deposits/{depositId}/closure-preview` → `POST /deposits/{depositId}/servicing-requests/preview`,
action `servicing.closure.preview` → `servicing.request.preview`, with
`x-fd-supersedes: [servicing.closure.preview]`.

Added exactly as specified, unchanged. `requestType` is a `ServicingRequestType`, so partial
withdrawal, claim settlement and loan against deposit arrive as **enum values rather than new
endpoints** when they activate. A request type with no cost consequence returns
`previewApplicable: false` and no figures rather than an error.

## 5. Tax folded into servicing

Removed: `POST /deposits/{depositId}/tax-declarations` with its `on_tax_declaration` callback,
and `GET /deposits/{depositId}/tax-profile`.

Nothing was lost, because the servicing model already carried the pieces:

- Submission runs as `ServicingRequestType.TAX_DECLARATION_SUBMIT` carrying
  `ServicingRequestPayload.taxDeclaration` — both already present in v0.1.0.
- The position is readable on `Deposit.taxProfile` via `deposit.read`.
- **Added:** `ServicingCallback` now carries a `taxProfile` block, so the acceptance or coded
  rejection of a declaration and its effect on the applicable TDS rate arrive **together, on
  the callback that resolves the request** — which is what the dedicated `on_tax_declaration`
  callback carried. Without it an investor app would have to re-read the whole deposit to learn
  whether TDS had changed.

The `Documents & Tax` tag is retained: TDS certificates and interest certificates are still
documents, and `document.list` / `document.read` still serve them.

---

## Equivalence note

| | Before | After | Beckn | OCEN 4.0 |
|---|---|---|---|---|
| **Catalog publication** | 4 actions | none | `on_search` catalog push | **No APIs** — portal only |
| **KYC recognition** | application-scoped only | issuer-scoped read before the journey | none | `GetKYCMethods` → `TriggerKYC` → `KYCStatus`, all loan-scoped |
| **Cost disclosure** | closure only | typed by `requestType` | none | none |
| **Tax** | 2 dedicated endpoints | a servicing request type | none | none |

The KYC change is the one with no precedent in either. OCEN's KYC operations all hang off a
loan application, so OCEN has the same blind spot v0.1.0 had: a returning borrower is
indistinguishable from a new one until the application exists.

---

## Verification

- OpenAPI 3.1 validation: **PASS**
- 138 internal `$ref`s, **0 broken**
- **0** orphaned examples, **0** unreferenced schemas
- Every operation carries `x-fd-action`, `x-fd-mode`, `x-fd-caller`, `x-fd-callee`, `x-fd-phase`
- 14 worked payloads validated against their component schemas: **0 failures**
- Docs page renders with no console errors, no horizontal overflow at 390px

## Open question for the next pass

v0.1.1 and v0.2.0 are now divergent branches off v0.1.0. v0.2.0 fused `eligibility.check` into
`quote.request`, merged `nominee.register` into `party.upsert`, dropped
`application.resume` and `funding-account`, and collapsed the four catalog actions into one
before this version removed them entirely. Those are defensible changes — several match the
fusions recommended earlier — but they are **not** in this branch. Decide which line is the
trunk before either is frozen.
