# ONDC FD Protocol — v0.1.2-draft

**Base:** v0.1.1-draft · **Date:** 9 October 2026 · **Status:** draft for review

Surface: **35 request actions · 15 paired callbacks · 8 webhooks · 110 typed schemas.**
The action surface is unchanged from v0.1.1. One schema is new in this version (`TermsDigest`);
the others since the v0.1.1 changelog came with Document Protection and the Stable Money
feedback changes (`FieldConstraint`).

All edits are made in the modular source under `spec/src/`; `spec/ondc-fd-protocol.yaml` is
bundled from it.

## State integrity

These additions give the protocol the benefits of statelessness: both parties can prove
they are acting on the same state, and either can recover after a lost or out-of-order
message. Summarised in the spec under **State and consistency**.

**1. Optimistic version guard.**
- `Application.version` is issuer-assigned, set to `1` on create and incremented by one on every change.
- `correlation.applicationVersion` is required on the 10 state-changing booking actions, which are now marked `x-fd-version-guard: application`. It is also required on every issuer message that carries an application.
- A stale or absent version gets `FD-PROTOCOL-0011 STALE_APPLICATION_STATE`. The idempotency replay check runs first.
- An investor app discards any snapshot with a version lower than the one it holds, so callbacks that arrive out of order are harmless.

**2. Signed quote digest.**
- New `TermsDigest` schema: BLAKE2b-512 over the RFC 8785 canonical form of the quote's binding fields, base64-encoded.
- `Quote.termsDigest`, `signature` and `signatureKeyId` are now required. The signature is Ed25519 with the issuer's Registry key.
- `application.confirm` and `payment.instruct` must echo the digest as `quoteDigest`. A mismatch gets `FD-PRODUCT-0011 QUOTE_DIGEST_MISMATCH`.
- The digest is recorded on `Application` and `Deposit`. The worked example's digest is computed for real and verifies.

**3. Cross-call consistency (FD-IDN-06, previously in the PRD only).**
- The `Application` description now carries an established-fields table.
- A call that contradicts an established field gets `FD-PROTOCOL-0012 DATA_MISMATCH_WITHIN_APPLICATION` with a `fieldPath`. This is distinct from `FD-IDENTITY-0011`, the same reason when a submitted value contradicts the issuer's own KYC or customer record; both are now in the code registry.
- The only ways to change an established field are a re-quote or a correction the issuer has asked for through `ActionRequired`.

**Supporting changes.**
- New `RejectionReason` values: `STALE_APPLICATION_STATE` and `QUOTE_DIGEST_MISMATCH`.
- New `x-fd-error-codes` registry on the `Error` schema. `gen_inventory.py` now writes it into the generated error catalogue.
- Three new `ErrorResponse` examples, and version numbers threaded through the worked journey.
- `spec/ondc-fd-protocol.json` regenerated from the YAML. It had fallen behind the YAML before this change.

**Verification.**
- OpenAPI 3.1 valid.
- All worked payloads validate against their schemas, for both the canonical and the paired variant.
- `check_generated.py` passes.
- The docs site has been regenerated.
