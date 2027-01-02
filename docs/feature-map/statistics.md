# Usage

Routes: `/statistics`, `/statistics/all`

Usage answers four questions: what is left of each plan, what was spent, how much was read and written each day, and which AI, agent or app did it. "All numbers" (`/statistics/all`) holds the rest: more tables, filters, single runs and the comparison of two versions. The numbers come from the same records as the ones in chats and on AI models. Those records hold names, times and amounts, never what was said. The page was once called "Activity" and "Statistics"; its address stayed.

## Sub-features

- `statistics-plans`: one card for each plan an AI signs in with ("Claude plan", "41% left", "full again on Friday, 18:00"). Several AIs on one plan share a card. The limit with the least left counts, as on the page AI models. "All limits" opens a side sheet with every limit, the AI models on this plan and "Refresh". While FLUJO checks a plan again, the last number stays, or the card says "Checking…"; when that check fails, the number says how old it is. "Why?" is only there when the check found no number.
- `statistics-spent`: one card for each AI service that says what its answers cost (OpenRouter does), with the sum for the chosen days. FLUJO never estimates a price, so a service that stays silent has no card. If storage is unavailable, unwritten usage records stay in one durable batch spool, are loaded after restart and retry until storage returns. Until then, Usage says how many records are missing from the totals.
- `statistics-month`: once the amount set under "Settings" → "Spending per month" is spent, one line at the top of every page, from the next page the person opens on, says what was spent as far as the services say, that everything goes on (or that automations rest until next month, if the person wanted that), and has "Show the numbers", "Change the amount" and "OK".
- `statistics-any-range`: the button at the upper right chooses the days: "Today", "Last 7 days" (at the start), "Last 30 days", "Last 90 days", "This month", "Last 12 months", "Since the first day" or "Other days…" (two dates in any order; one alone is that day). There is no longest time. Days are days in the time zone of the browser.
- `statistics-chart`: "Read and written per day": one bar for each day, in tokens, and the sum above it. Longer times show weeks, then months. Pointing at a bar or reaching it with the arrow keys tells its number; choosing it shows only its days, and Back returns. The highest bar is named.
- `statistics-table`: the tabs "By AI", "By agent" and "By app". AIs show runs, how many worked, tokens and cost ("in your plan", "nothing" for one that runs at home, or the sum the service told); agents show their working time instead of the cost; apps how often they were used, how many uses worked and how long one took. "Show more" goes on to the last row; when the numbers are read again, all open rows are read again together. A name opens "All numbers" at its top with only its numbers, and Back returns to the same row. Two things with the same name get something that tells them apart: the service of an AI model, the folder of an agent, the agent of a step, or the end of the ID. All chats with an AI alone and all helpers made for one task share the row "Without an agent". "By automation" and, for the owner of a workspace, "By person" are there when there is something to show. The cost has a column only when at least one service told it.
- `statistics-search`: a table with more than ten rows has "Search" above it. It finds rows by the name a thing has now or by its ID, also those on pages nobody has opened. The words stand in the address, so Back returns to what was found; another tab starts without them.
- `statistics-tabs`: "All numbers" has "Overview", "AI models", "Agents", "Automations", "Apps and tools", "Services and keys", "Machines", "Steps", "Helpers" and "Compare versions". They stand side by side where all of them have room, else one field offers them; so do the parts of every page. A column heading sorts by it. The owner of a workspace also has "People". An admin can add up "All workspaces together". What was deleted keeps its name with "(deleted)", and an agent with memory has one row for everything its inner parts did.
- `statistics-summary`: the cards of the overview: runs, how many worked, tokens, working time, failed tool uses and how much was reused instead of read again. When an AI service did not say how many tokens it used, the page says "not reported" instead of 0.
- `statistics-reasons`: the overview also says why something failed, where the time went and what kind of content tools sent and received.
- `statistics-nudges`: "Times FLUJO helped along" on the overview counts each time FLUJO stepped in to keep an AI going (a repeated tool call, a step that stopped too early while nobody was there, a step that reached its limit, a missing answer, an empty answer), by kind.
- `statistics-filters`: "Filter and sort" opens a side sheet: who started a run, how it ended, how helpers worked, what was reused, what tools sent or received, the order of the tables, and any AI, agent, app, tool and more by its name or ID. An ID that names nothing leads to "Nothing fits these filters". Every choice counts at once and stands above the numbers, where it can be taken away again.
- `statistics-details`: "Single runs", "Single tool uses" and "Single calls of helpers" on the overview open a side sheet, the newest first, with "Show more". Old single uses make room on the disk after a while; the sheet says from which day on there are any.
- `statistics-compare`: "Compare versions" shows two saved versions of an agent side by side as soon as both are chosen (each by the agent's name and its runs, with the end of its ID where the name is not enough; a version recorded without a name is called "Version of" and the first of all days it ran on, here and in the filters), and warns when one of them has too few runs.
- `statistics-address`: the days, the tab, the filters and the order stand in the address, so Back, reload and a copied link keep them.
- `statistics-preparing`: after an update, FLUJO adds up older days in the background. Until that is done, both pages show the right numbers and a line that says so; when a first look takes longer than five seconds, a line says why.
- `statistics-current`: both pages read the numbers again every minute while someone looks. When that fails, the last numbers stay, a line says so (also when they are still those from before the last choice), and FLUJO tries again every ten seconds.

## How to get to it (user POV)

- Choose "Usage" in the left column (`data-tour="nav-statistics"`, at the bottom).
- Open `http://127.0.0.1:<port>/statistics` directly, or `/statistics/all` for all numbers.
- An address can name everything: `?period=today|30|90|month|year|all`, `?from=2026-07-01&to=2026-07-31`, `?by=flows|apps`, and on `/statistics/all` also `?show=apps`, `?flowId=<id>`, `?status=error` and `?sort=tokens&direction=desc`.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. Numbers only appear after some runs; a fresh instance says "No numbers yet". To see the pages with numbers, let `writeUsage(<data folder>, { days: 40 })` from `e2e/features/usage-records.mjs` write forty days of made-up records into the folder given to `launch --data-dir`.

- **Without numbers**: `node scripts/flujo-drive.mjs steps /statistics --file docs/feature-map/steps/usage-empty.json` → "No numbers yet" with "Start a chat"; "Last 30 days" and "Other days…" change the address, and "All numbers" leads back to "Usage".
- **With numbers**: `node scripts/flujo-drive.mjs text /statistics` → the sum, one bar for each of the last 7 days and the table by AI.
- **One table of all numbers**: `node scripts/flujo-drive.mjs shot "/statistics/all?show=apps" --out usage-apps.png` → "Apps" and "Tools".
- **In a real browser with 2,000 AIs, a keyboard, 360 px and 200 %**: `npx playwright test -c playwright.features.config.mjs usage` with `FEATURE_BROWSER_APP_DIR` set to a folder with a production build.
- **Proof**: an ARIA snapshot and a screenshot of `/statistics` with the cards, the chart and the table.

## Gotchas

- "Worked" counts finished runs only: a run somebody stopped, or one that still goes on, neither worked nor failed.
- The plans are read by the same panel as on AI models. A throwaway instance without a signed-in AI shows no cards; a check can answer `/api/model/allowance` itself.
- When FLUJO does not know the browser's time zone, both pages say that days are counted in world time.
