---
description: Look up an FD field, action, enum value or error code in the spec and guide before using it
argument-hint: <field | action | value | error code>
---
Look up `$ARGUMENTS` in the FD spec before anyone uses or denies it.

1. Spec: `fd-protocol/spec/ondc-fd-protocol.yaml` (0.1.4). Load it with a short Python script (PyYAML), don't grep alone. Search schema `properties`, `enum`, `x-fd-reserved-values`, `x-fd-active-values`, operation `x-fd-action`, `x-fd-caller`, `x-fd-mode`, `x-fd-in-reply-to`, `x-fd-requirements`, and `Error.x-fd-error-codes`. Follow every `$ref`.
2. Guide: https://fd-ten-eta.vercel.app/docs (page list in `/sitemap.xml`). For behaviour (order, states, failure paths, who does what) read the relevant page and quote it. The guide's prose is normative where the spec is silent.
3. If it existed in 0.1.2, compare with `archived/fd-swagger/swagger.json` and say what changed.
4. Answer with: where it is defined (schema path / operation), its type and allowed values, reserved values, which actions use it, and exact quotes. If spec and guide disagree or are silent, say so and propose a row for `docs/fd/DECISIONS.md` with both quotes.

Never state that something is missing until the whole spec and the guide have been searched.
