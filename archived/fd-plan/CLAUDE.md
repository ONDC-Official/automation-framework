# fd-plan: FD on the ONDC Protocol Workbench

Planning work for the non-Beckn Fixed Deposit protocol (FD v0.1.2): the plan page, the flow generator, the component guide,
the reviewer sign-off page, and the protocol pack the workbench will load.

## Start here

1. **Read `PLAN.md` first.** It is the decision log. Its "Resume here" section has the live artifact versions, where things
   live inside each page, and every test command; "Still open" has the decisions not yet made.
2. **Log every decision and change in `PLAN.md` in the same turn**: the change log entry, the live versions, and "Still open"
   when a question is raised or settled. A change that is not in PLAN.md is lost to the next session.

## Rules

- **Verify against the FD spec, never from memory.** Two sources of truth:
  - the developer guide: https://fd-ten-eta.vercel.app/docs
  - the swagger: `../fd-swagger/swagger.json` (YAML despite the name). Before saying a field, value, enum, state or error code
    exists or does not, search it: schema `properties`, `enum`, `x-fd-active-values`, `x-fd-reserved-values`, `x-fd-*` on operations.

  Every rule, order and field in the tool and pack must trace to one of them. Where we decide something the spec does not
  say, mark it as ours (or ASSUMPTION) and list it in PLAN.md.
- **The flow generator asks only for flow-shaping inputs**: a field goes in the form only if some rule in the capability map
  (`RULES`, R01–R55) reads it.
- **Don't use `automation-specifications`** (the Beckn-era specs); FD is not Beckn.
- Keep it simple: few components, correct protocol names, click not hover, no developer plan inside the pages.
- Never put personal details (names, emails) in requests to outside services.

## Layout

| Path | What |
|---|---|
| `PLAN.md` | decision log; read first |
| `TEMP-review-page-plan.md` | proposals for the review page, not yet decided |
| `index.html` | plan page |
| `flowgen/index.html` | flow generator: declaration → validation → facts → rules → skeletons → blocks → steps; embeds the spec and the pack |
| `components/index.html` | component build guide |
| `scope/index.html` | build scope: existing files that change, the new service's file tree, the 10 development steps |
| `review/index.html` + `review-data.json` | reviewer sign-off page; data built by `tests/build-review.js`, never edited by hand |
| `pack/` | protocol pack (errors, journey, supported values, templates, rules, capability map, skeletons, blocks, `pack.lock`); generated parts built by `tests/build-pack.js` |
| `tests/` | jsdom tests, golden flows (`tests/golden/`), builders; `npm install` here once |

The pages are published as claude.ai artifacts; links and sharing are in PLAN.md's Deliverables table. Republish from these
files, with the live version from PLAN.md as the base.

## After changing the tool

Run the suites listed in PLAN.md. At least: tool-engine, golden (a diff in the golden flows must be read and approved, not
just updated), and tool-checks with `5000 7`. Then rebuild the pack (`build-pack.js --embed`) and the review data
(`build-review.js`, after tool-checks), and run pack, review-page, dry-run and r20-walkthrough.
