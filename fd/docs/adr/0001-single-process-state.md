# ADR 0001: The FD workbench keeps its state in one process, for now

**Status:** Proposed. Needs the owner's decision before phase 9 (website and deploy). Phase 8 built
runs and certificates behind store interfaces with file-backed implementations (option A's
shape), so the choice of Redis/Mongo is still open and does not block certification.
**Date:** 28 Nov 2026

## Context

The HLD's FD stack (option C) keeps durable state in shared stores: replay and idempotency
records in Redis, and evidence, sessions, runs and verdicts in Mongo. It runs fd-transport as a
service any number of instances can share.

Phases 3 to 7 built something different. Everything runs in one Node process
(`apps/fd-workbench`), and its state is:

| State | Where it lives now | Lost on restart? |
|---|---|---|
| Replay and idempotency records (`sender\|recipient\|action\|message_id`) | fd-transport memory; pruned once `ttl` + clock skew has passed | Yes. A copy that arrives after a restart and within its ttl is processed again. |
| Applications, quotes, consents, deposits, servicing requests, grievances | `IssuerModel` memory | Yes. After a restart the issuer holds only the worked deposit and refuses everything else with `FD-PROTOCOL-9111`. |
| Registered participants | `.fd-workbench/participants.json` | No |
| Signing keys, control token and TLS key (0600), TLS certificate | `.fd-workbench/` | No |
| Evidence | memory (last 2000) plus `.fd-workbench/evidence.jsonl`, masked | The file stays |
| Scenario and pack results, for reports | memory | Yes |
| Sessions and runs | none: a report judges a participant over a `since` window | n/a |

## Why it is like this

The phases so far had to prove the protocol was implemented exactly: signing byte-identical to
ONDC's SDK, all 134 reference figures, the spec's guard order, 29 certification scenarios. One
process with no external services made that quick to test: every test starts a fresh workbench
in about a second, and CI needs nothing but Node.

## The decision needed

For a single engineer testing their own app locally, the current design is sufficient. It is
**not** sufficient for the hosted workbench of phase 9, where:

1. **More than one instance** would each keep their own replay records, so a duplicate sent to
   a second instance would be processed twice. The spec's idempotency rule would be broken.
2. **A restart or deploy** forgets every application in flight; participants mid-journey would
   get `FD-PROTOCOL-9111` for their own objects.
3. **Certification needs a run**: a named, bounded set of exchanges with a verdict that is
   stored, signed by the Network Admin (phase 8) and reproducible. A `since` window over one
   process's memory is not that.
4. **Several participants testing at once** share one issuer model and one evidence log. Holder
   checks (P-8) keep them apart, but a report is per participant, not per session.

Options:

- **A. Adopt the HLD's stores before phase 9.** Put the replay store and the issuer's records
  behind interfaces (the edge already takes a `Registry`; the same shape works for a
  `ReplayStore` and an `IssuerStore`), with in-memory implementations for tests and
  Redis/Mongo ones for the hosted workbench. Add a session/run model: a run has an id, a
  participant, a start and end, and its evidence and verdict are stored against it.
  *Recommended.* It is the HLD's design, and the interfaces keep the tests as fast as now.
- **B. One instance per participant session.** Start a workbench per session and keep it
  single-process. Simple, but restarts still lose state and it does not scale.
- **C. Keep it local only.** Ship the workbench as a tool participants run themselves, and drop
  the hosted phase 9. This contradicts the HLD and decision 3 (login → session → `/fd/*`).

## Consequences of leaving it as is

Nothing in phases 0 to 7 depends on the choice. Phase 8 needed a run model and durable
certificates: it has them as `RunStore` and `CertificateStore` (one JSON file per record,
written atomically, kept across restarts). What still depends on the choice is the hosted
workbench of phase 9: several instances, the replay store, and the issuer's records.
