# Statistics (Activity)

Routes: `/statistics`

Statistics shows how the user's agents have been behaving: how many runs there were, how many succeeded, tokens used, run time, failed tool calls and cache hits. Numbers come from run records with private content removed; no conversations or keys are shown. The user picks a date range and filters, then looks at rankings per flow, trigger, model, provider, node, tool and subflow, opens a detail list of single runs, or compares two saved versions of a setup side by side. The navigation calls this page "Activity"; the page itself is titled "Statistics" and marked "Experimental".

## Sub-features

- `statistics-plans`: "Subscription allowance" at the top shows what is left of each plan, when each limit resets and why a number is missing; "Refresh" asks again. It is there once an AI with a sign-in or a plan is saved.
- `statistics-summary`: summary cards "Logical runs", "Success rate", "Tokens", "Run wall-clock time", "Failed tool calls" and "Cache hit rate". When model calls ran but their AI server sent no token counts, "Tokens" says "Not reported" instead of 0.
- `statistics-filters`: "Shared filters" with "From", "To", "Sources", "Statuses", "Subflow mode", "Cache outcome", "Content category", "Sort by" and "Direction"; "Reset" and "Refresh" buttons.
- `statistics-tabs`: views "Overview", "Agents", "Executions", "Models", "Providers & Keys", "Nodes", "Tools", "Subflows", "Compare".
- `statistics-nudges`: on "Overview", the "FLUJO nudges" box counts each time FLUJO stepped in to keep a model going (a repeated tool call, an unattended step that stopped early, a step that reached its round limit, a missing answer, a request sent again after an empty reply), by kind. It says "FLUJO did not need to step in." when there were none.
- `statistics-drilldown`: choosing a row in a ranking, or a day in a chart, applies it as a filter for the whole page.
- `statistics-any-range`: any range of days since the first one, in the time zone of the browser. A ranking with more than 100 rows ends with "Load more".
- `statistics-details`: "Open metadata details" buttons open a side panel listing single runs, tool calls or subflow calls, newest first, with "Load more" and "Close".
- `statistics-compare`: "Revision comparison" with "Baseline revision", "Candidate revision" and "Compare revisions".

## How to get to it (user POV)

- From any page in the More group (Automations, Meetings, Settings), choose the `Experimental` section tab, then `Activity` in that menu (`data-tour="nav-statistics"`).
- On a window 1199 px wide or narrower, choose "Open navigation menu", then `Activity` under the "Experimental" heading.
- Open `http://127.0.0.1:<port>/statistics` directly.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. Numbers only appear after some flows have run; a fresh instance shows "No telemetry for this selection".

- **Open the page**: `node scripts/flujo-drive.mjs open /statistics` → heading "Statistics" with "Shared filters" (or, with no data, "No telemetry for this selection").
- **Read the numbers** (needs runs in the chosen date range; a fresh instance has none): `node scripts/flujo-drive.mjs text /statistics` → the summary cards and the "Overview" tab when there is data.
- **See the empty state on a fresh instance**: `node scripts/flujo-drive.mjs text /statistics` → "No telemetry for this selection" (the tabs and detail buttons below stay hidden until there is data).
- **Look at one view** (needs runs in the chosen date range; a fresh instance has none): `node scripts/flujo-drive.mjs click /statistics --role tab --name "Agents" --then-shot statistics-flows.png` → the agent ranking table.
- **Open run details** (needs runs in the chosen date range; a fresh instance has none): `node scripts/flujo-drive.mjs click /statistics --role button --name "Open metadata details: Runs" --then-aria statistics-runs.aria.txt` → the "Details · Runs" side panel.
- **See the nudge counts** (needs a run in which FLUJO stepped in, for example an unattended run whose step stopped early): `node scripts/flujo-drive.mjs text /statistics` → "FLUJO nudges" with one row per kind.
- **Proof**: an ARIA snapshot and a screenshot of the Statistics page with the summary cards.

## Gotchas

- The default range is today and the six days before it, in the time zone of the browser.
- The tabs and detail buttons only appear when there is data for the chosen range.
- Clearing either date shows "Choose both days." and disables "Refresh".
