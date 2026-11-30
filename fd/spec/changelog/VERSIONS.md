# ONDC FD Protocol — version register

[change this to redeploy - v.y]

**Current version: `v0.1.4-draft`** · last updated 23 October 2026

The current specification is `spec/ondc-fd-protocol.yaml`, bundled from the modular source
under `spec/src/` (one folder per domain — edit there, never the bundle; see
`spec/src/README.md`). Everything under `spec/alternatives/` is kept for the record and
**none of it supersedes the current version**.

---

## Current

| | |
|---|---|
| **Version** | `v0.1.4-draft` · payload version `1.0` · envelope version `1.0` |
| **Spec** | `spec/ondc-fd-protocol.yaml` — bundled from `spec/src/` by `spec/bundle.py` · `spec/ondc-fd-protocol.json`, its JSON twin, written and drift-checked by `spec/check_generated.py` |
| **Browsable reference** | The docs site (`docs-site/`, built by `npm run gen:build`). `spec/ondc-fd-protocol-docs.html` is **stale** — it has no generator and no longer matches the spec; kept for the record, not to be relied on |
| **Generated artefacts** | `spec/generated/` — action inventory, error catalogue, reserved-shape register |
| **Changelog** | `CHANGELOG-v0.1.4.md` · previous: `CHANGELOG-v0.1.3.md`, `CHANGELOG-v0.1.2.md`, `CHANGELOG-v0.1.1.md` |
| **Surface** | 35 request actions · 15 paired callbacks · 10 webhooks · 130 typed schemas · 34 paths |
| **Verification** | `validate_examples.py`: PASS — 982 refs, 0 broken · 0 orphaned schemas or examples · 18 annotated enums consistent · 70 worked payloads validated · 69 negative cases rejected · every worked context at release 0.1.4 (canonical and paired variant) · `example_figures.py`: 134 figures reproduce to the paisa |
| **Variant** | `spec/ondc-fd-protocol-paired.yaml` — the same protocol with paired paths instead of callbacks, OpenAPI 3.0.3. See below |

v0.1.4 is v0.1.3 on ONDC transport. Every body carries an ONDC `context` beside
`fdEnvelope`, holding only the fields the ONDC gateway reads to route a message; action names
use underscores, never dots (`quote_request`, not `quote.request`); a
`discovery_schemes_query` may leave out the issuer to be broadcast; every action keeps its
v0.1.3 resource path, with `context.action` naming it; and every
acknowledgement is ONDC's — `202` for an accepted asynchronous action, `200` for a `NACK`,
`message.ack.status`, and a `GatewayError` when the gateway itself refuses; and every action has one direction, so the gateway never routes a
message back to its sender. What each action does is unchanged. v0.1.4 also declares `kyc_status_read` indicative and caps a
message body at 8 MiB. See `CHANGELOG-v0.1.4.md`, which also lists the recommended next
changes — first among them, discovery that works whether it is routed to the index or broadcast.

v0.1.3 was v0.1.2 with minor and NRI nominees, appointees, a nominee cap and successive
nomination under one writer with capture evidence; a normative interest computation; binding,
banded withdrawal previews whose terms travel with the deposit; and partial withdrawal for
the sole resident holder. See `CHANGELOG-v0.1.3.md`.

It keeps all of v0.1.2's **state integrity** — three rules that give the protocol the
benefits of statelessness, letting both parties prove they are acting on the same state:

- an issuer-assigned application `version`, checked on every state-changing booking action
  (`FD-PROTOCOL-0011`)
- a signed quote `termsDigest`, echoed on confirmation and payment (`FD-PRODUCT-0011`). From
  v0.1.3 it also covers the quote's `partialWithdrawalTerms`
- the cross-call consistency rule FD-IDN-06 (`FD-PROTOCOL-0012`)

v0.1.2 was v0.1.1 plus state integrity, with the action surface unchanged. v0.1.1 was v0.1.0
with five changes: the catalog publication surface removed, the discovery change feed
removed, an issuer-scoped KYC status read added, the closure preview generalised by request
type, and tax folded into servicing.

> v0.1.2 and v0.1.3 were drafted in parallel, each on v0.1.1, and merged on 16 October 2026.
> v0.1.3 is the merged line and contains everything in both; v0.1.4 contains all of v0.1.3.

The spec carries its own status machine-readably as `info.x-fd-status: CURRENT`, so any
tooling reading the document can tell which line it is on without consulting this file.

---

## Variant of the current version

### `spec/ondc-fd-protocol-paired.yaml` — paired paths, OpenAPI 3.0.3

**The same protocol as the current version, in a different encoding.** Not a different
version: same 35 request actions, same envelope, same 130 schemas, same obligations. Both
files report identical action counts, and `spec/check_generated.py` fails if the variant
stops matching what `gen_paired.py` produces from the canonical spec.

| | Canonical | Paired variant |
|---|---|---|
| File | `spec/ondc-fd-protocol.yaml` | `spec/ondc-fd-protocol-paired.yaml` |
| OpenAPI | 3.1.0 | **3.0.3** |
| Paths | 35 | **60** |
| Response legs | `callbacks` on the forward operation | 15 first-class paths, all tagged *Response legs — Investor App hosts* |
| Event pushes | top-level `webhooks` | 10 first-class paths: 9 tagged *Event pushes — Investor App hosts*, and `sla_escalation` tagged *Event pushes — Issuer hosts* |
| Renders in `editor.swagger.io` | no — 3.1 | **yes** |
| Server codegen for the Investor App | no | **yes** |
| Authoritative | **yes** | no — generated |

**Why it exists.** Swagger UI does not render OpenAPI 3.1 `webhooks`, its callback rendering
is thin, and the classic `editor.swagger.io` does not read 3.1 at all. In the tool most
reviewers reach for, the asynchronous half of the protocol was invisible. This variant makes
every leg a path, so it renders anywhere and an investor app can generate a server from it.

**How to keep it honest.** It is generated, never hand-edited. One command regenerates it,
its JSON twin and both action inventories (`spec/generated/`, `spec/generated-paired/`);
the same script without `--write` is the drift check CI runs:

```
python3 spec/check_generated.py --write   # after changing anything under spec/src/
python3 spec/check_generated.py           # fails if any generated file does not match
python3 spec/validate_examples.py         # refs, orphans, enums, worked and must-fail payloads
python3 spec/example_figures.py           # every money figure reproduces to the paisa
```

**Where each leg is hosted** is read from the leg's own `x-fd-callee`, never assumed. A
canonical callback's URL is a runtime expression ("back to whoever sent the request"), and
a path needs a fixed host. Since v0.1.4 every action has one direction — the ONDC gateway
routes on the action name — so every leg and push has exactly one host, and no path is
hosted by both parties.

A second hand-maintained surface is exactly how OCEN ended up with two divergent live specs
(`/apis` and `/api`) with no deprecation notice — a documented problem that cost its
implementers real time. Regenerate; do not edit.

**What the 3.0.3 downgrade changed**, all mechanical and semantics-preserving: 58 `const`
values became single-value `enum`s, 41 schema-level `examples` arrays became `example`
singulars, three `contentEncoding: base64` became `format: byte`, and `info.summary` folded into
`info.description`.

---

## Alternatives

### v0.1.3 — superseded by v0.1.4, which contains all of it

v0.1.2 merged with nomination, interest computation and withdrawal (`CHANGELOG-v0.1.3.md`,
12 October 2026, merged 16 October 2026). 35 request actions with dotted names, 124 schemas,
transport fields inside `fdEnvelope`. Not snapshotted: it is in git history.

### v0.1.2 — superseded by v0.1.3, which contains all of it

v0.1.1 plus state integrity (`CHANGELOG-v0.1.2.md`, 9 October 2026). 35 request actions,
110 schemas. Not snapshotted: it is in git history on `main`, and nothing in it was dropped
when it was merged into v0.1.3.

### `spec/alternatives/v0.1.1/` — superseded by v0.1.2

v0.1.1 as it last stood: bundle, JSON and generated artefacts as of commit `069c8b2`.
35 request actions, 109 schemas. There was no state integrity; nominees could not be
minors, there was no nominee cap or mode, the interest computation was cited but undefined,
and partial withdrawal was reserved.

### `spec/alternatives/v0.1.0/` — superseded

The first complete Phase 0 surface. 41 request actions, 16 callbacks, 8 webhooks.

Retains everything v0.1.1 removed: the four catalog publication actions, `discovery.changes`,
the two dedicated tax endpoints, and a closure preview hard-coded to premature withdrawal.
Useful as the reference point for what changed, and as the base any future branch should fork
from.

### `spec/alternatives/v0.2.0/` — divergent branch, not merged

A **separate line off v0.1.0**, built in another session. It made the same five changes, and
then went further:

- fused `eligibility.check` into `quote.request`
- merged `nominee.register` into `party.upsert`
- dropped `application.resume` and `funding-account`
- collapsed the four catalog actions into one `catalog.publish` before v0.3.0 removed it

Those fusions are **not** in the current version. Several of them are good — they match
fusions recommended in review, on the grounds that a nominee *is* a `Party` with
`role: NOMINEE`, and that `resume` is a read with a different authorisation basis. They were
left out of v0.1.1 only because the instruction was to patch v0.1.0, not to adopt v0.2.0.

**This is the one open question in the version tree.** If the two lines are reconciled, the
decision is whether v0.2.0's journey fusions come into the current line. Deciding it is
cheap now and expensive after anyone builds.

### `spec/alternatives/v0.3.0/` — abandoned

Built on v0.2.0 rather than on v0.1.0, which was not the intent. Retained only so the
reasoning in its changelog survives — in particular the D-15 analysis of where catalog
publication should live, and the observation that removing publication puts the protocol
exactly where OCEN 4.0 sits today: read-only registry lookups with product creation out of
band, which OCEN's own documentation names as a scale bottleneck.

Do not build from it.

---

## Regenerating

The action inventory, caller/callee table, error catalogue and reserved-shape register are
**generated from the specification**, never maintained beside it:

```
cd spec && python3 gen_inventory.py ondc-fd-protocol.yaml
```

This is binding, not a convenience. It is the direct answer to OCEN's two divergent live
surfaces and its documented-but-absent dispute APIs — a hand-maintained API list drifts from
the spec, and the drift is only discovered by an implementer.

---

## Open decisions carried by the current version

| # | Decision |
|---|---|
| **D-13** | How `KYC_PROVIDER`, `DATA_PROVIDER` and `REGULATOR` are expressed on an ONDC Registry that today admits only buyer app, seller app, both and gateway. Blocks the Phase 1 build |
| **D-14** | The ONDC `domain` code FD participants subscribe under. Gates registry onboarding, so it needs raising early. `Context` uses `ONDC:FIS14:FD` pending allocation |
| **D-15** | Where catalog publication lives, now that the publication surface is withdrawn. The read side is unaffected, but no issuer can onboard a scheme until this is settled |

The full list with recommendations is in the spec under `info.x-fd-open-decisions`. The docs
site deliberately does not publish it.
