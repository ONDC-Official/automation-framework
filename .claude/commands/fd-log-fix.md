---
description: Record a local FD workaround in FD-LOCAL-FIXES.md
argument-hint: <what was broken and what you did>
---
Add the workaround described in `$ARGUMENTS` (or the one just made in this session) to `FD-LOCAL-FIXES.md`:

- In "Gaps fixed locally": next number; the gap (symptom and cause); the local fix and exactly where it lives (file, image, compose, command); the real fix needed and in which repo; status `local`.
- If it changes something that must be undone later, add a row to "Side effects to undo or keep in mind".
- If the gap is known but not fixed, add it to "Gaps still open" instead.
- If a real fix was merged upstream, set that row's status to `upstream` with the PR link.

Show the rows you added.
