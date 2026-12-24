# Automations

Routes: `/automation/triggers`, `/executions` (older address, same screen)

On the Automations page a user makes an agent run by itself, without opening Chats: on a schedule, when a webhook URL is called, when files in a folder change, when an MCP tool server reports an event, when a watched tool's result changes, when a website changes, or when another agent finishes. Each trigger is a card the user can switch on or off, run now, edit, move to a folder, delete, and expand to see its run history. One page-wide switch pauses or resumes every trigger at once.

## Sub-features

- `automations-list`: cards for every trigger, each showing whether it is armed (for example "Next run: …" or "Paused (global)"), how many starts are waiting and how long the oldest has waited, and its last run. The list is there at once after FLUJO starts, also with hundreds of automations and agents with much memory.
- `automations-create`: "New automation" (in the header, and again on the empty page) opens the "New automation" dialog with the tabs "1 · When should it run?" and "2 · What should it run?"; "3 · Start restrictions" joins them after "Show advanced options" (next to the tabs), or right away when the automation already uses a restriction.
- `automations-trigger-types`: seven kinds to pick from: "On a schedule", "When called (webhook)", "When files change", "Watch a tool", "A connected app reports an event", "When a website changes", "When another agent finishes".
- `automations-event-source`: on "A connected app reports an event", "What the server sends" picks "Events (delivery guaranteed)" or "Claude channel messages (no delivery guarantee)". The channel choice hides the event list and shows a yellow note that messages can be lost before FLUJO receives them. Once FLUJO receives one, its start is kept.
- `automations-event-delivery`: on "A connected app reports an event", after picking an event, "How events arrive" lists only the modes that event offers ("Push: right away, over the open connection", "Poll: FLUJO asks the server regularly", "Webhook: the server calls FLUJO") and preselects push when offered, else poll, else webhook. The choice is saved with the trigger. FLUJO writes each accepted event to the durable start line before a webhook is acknowledged or a source cursor advances.
- `automations-event-steer`: on "A connected app reports an event", the optional "Send to a running conversation (optional)" field takes a conversation id or a pasted chat link. While that conversation can take the event, it shows up as a message labelled "Event from <server>". If the conversation is busy, the event waits and is offered to it again; if it is no longer running, the event starts a run.
- `automations-target`: run "An agent" (picked with the "Select an agent" button) or "A Persona", with a "What should the agent do?" message sent on every run.
- `automations-restrictions`: what happens if a run is already going ("Already running" choice) and exclusive or emergency starts. Waiting in order is the default. A start is skipped only when the saved automation explicitly says to skip it.
- `automations-pause-all`: the "Run schedules" switch, labelled "Active" or "Paused", stops or arms every trigger. Starts already in the durable line keep their place and continue when schedules resume.
- `automations-card-actions`: per card "Run now", "Edit", "Move to folder", "Delete", "Turn on" / "Turn off", "Show run history" (every run since the automation exists; "Show older runs" adds the next page). Every "Run now" click starts immediately or joins the durable line, also while another run is active or the automation is off. Delete works at once, without interrupting a run already underway, and offers "Undo".
- `automations-recently-deleted`: "More options" → "Recently deleted" in the page header lists deleted automations for 30 days, each with "Restore" and "Delete for good". A restored automation has its run history and its waiting starts again.
- `automations-interrupted-run`: when FLUJO ended during a run, its row in the run history says so and offers "Run again", which gives the agent the same data. It is never repeated by itself.
- `automations-take-over`: with sign-in for several people on, in a team workspace, a card of an automation from before FLUJO remembered who set it up shows "FLUJO does not know who set this automation up, so it runs with the rights of the team’s owners. Take it over to let it run with yours." and "Take over"; pressing it saves the automation unchanged for the person who pressed it and the note goes away. It keeps running either way.
- `automations-problem-reports`: a run whose steps reported problems shows "Problems reported: N" on its row in the run history, and "Stalled" when a step stopped without handing on. The run's details (the "Full output" button) list each problem as kind, whether the run went on, how often, and what was wrong; for an automation that saves its conversations, "See the ticket on Home" opens the problem tickets.
- `automations-run-limit`: a run that stopped at a limit shows "Stopped at a limit" in its run history with a line saying which one: "A step used all its rounds, so FLUJO asked it to sum up what it did and what is left." or "The run kept passing between steps without using a tool, so FLUJO asked for a summary and stopped it." Its output is that summary.
- `automations-filter`: "Search automations…", "Status" and "Trigger" filters, "Group cards" (no grouping, folder, trigger, status) and "Sort automations".

## How to get to it (user POV)

- On a window 1200 px wide or wider, choose `More` in the top navigation; it opens Automations first. Both the `More` link and the `Automations` section tab carry `data-tour="nav-executions"`.
- On a narrower window, choose "Open navigation menu", then `Automations` under the "More" heading.
- From any other page in the More group (Meetings, Settings), choose the `Automations` tab in the row of section tabs.
- Open `http://127.0.0.1:<port>/automation/triggers` directly.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. A fresh instance has no triggers and one built-in agent, "FLUJO", which a trigger can run. Reading the page needs nothing.

- **See the empty page**: `node scripts/flujo-drive.mjs text /automation/triggers` → "Automations", "No automations yet" and a "New automation" button.
- **Open the new-trigger dialog**: `node scripts/flujo-drive.mjs click /automation/triggers --role button --name "New automation" --then-aria new-automation.aria.txt` → the "New automation" dialog on the "When should it run?" tab, with "On a schedule" chosen.
- **Create a trigger** (needs a flow): use `steps` with one browser session: click button "New automation", fill label "Name", click tab "2 · What should it run?", click button "Select an agent" and pick the flow card, click button "Save automation", then expect-text the trigger's name.
- **Run it once**: in the same `steps` file, click button "Run now" on the card, then click button "Show run history".
- **Proof**: an ARIA snapshot and a screenshot of the Automations page showing the new card and its run history.

## Gotchas

- Every command except `steps` opens a fresh page, so dialogs opened by one command are gone in the next. Use `steps` for anything with more than one click.
- Saving with no flow chosen does not show an error: the dialog jumps to the "What should it run?" tab and puts focus on the picker. An empty "Name" sends you back to the first tab the same way.
- The dialog opens with "On a schedule" set to every day at 09:00; that trigger will not fire during a short test. Use "Run now" instead.
- If the "Run schedules" switch is off, the page shows "Paused" and nothing fires on its own; cards say "Paused (global)". FLUJO must keep running for triggers to fire.
- The page reads itself again when an automation or a run changes, so wait for text instead of taking a snapshot straight away.
- Clicks match accessible names loosely and take the first match, so with several cards "Run now", "Edit" and "Delete" hit the first card. Filter with "Search automations…" first, or keep one trigger per test.
- With no flows, the "What should it run?" tab shows "No agents available. Create an agent first." instead of the "Select an agent" button.
- "A Persona" as the target needs a Persona, and Personas live under the Experimental menu.
- "3 · Start restrictions" is folded away for a new trigger: "Show advanced options" next to the tabs brings the tab and section back, and FLUJO remembers that choice. A trigger that already uses a restriction, an "Already running" choice other than waiting in order, or an exclusive or emergency start always shows it.
