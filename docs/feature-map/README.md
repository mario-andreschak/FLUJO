# FLUJO feature map

What a user can do on each page, how to get there, and how to drive it. People
and agents use the same names from here, so "the agent list" or "the Chats page"
means one thing. The `verify-flujo` skill (`.claude/skills/verify-flujo/SKILL.md`)
explains how to launch a throwaway FLUJO and drive these steps.

## Baseline

- Start from `node scripts/flujo-drive.mjs launch`: a free port and an empty
  data folder. Never drive the everyday FLUJO on port 4200.
- `node scripts/flujo-drive.mjs doctor` must pass before you trust a result.
- A fresh instance has the built-in agent "FLUJO" and four built-in Connected
  Apps (bash, browser, filesystem, flujo), but no AI model, chats, triggers
  or agents with memory. Each entry's Preconditions line says what it needs first.
- Run `node scripts/flujo-drive.mjs warm` once after `launch`, so dev mode has
  compiled every page before you time anything.
- The guided tour never opens by itself. Start it from Help;
  "Close tour" ends it.

## The frame around every page

One column at the left stands beside every page and stays when the page changes.
Only the sign-in page has none.

- From the top: "FLUJO" (leads to `/`), the workspace menu, "Make the column
  narrow", "New chat", "Search chats", "More for the chat list" (filter, group,
  "All meetings", "Connected chats", "Deleted chats"), the places Agents,
  Automations, Apps, Dashboard (its "+" opens a view of an app on every page), AI
  models and Machines, the chats, and at the bottom Usage, Settings and Help.
- The workspace menu carries the name of the workspace. It changes to another
  one, creates one, and "Name and folders: <name>" changes its name and the
  folders its agents may use; both are saved by themselves. "Delete: <name>"
  works at once, with "Undo" and "Recently deleted". Every window that shows a
  deleted workspace says so and offers "Bring it back" and the way to another
  one, also when a link leads there.
- Pages that no other page leads to yet stand under their place while it is
  open: "With memory", "Roles", "Improve agents" and "Packages" under Agents.
- Narrow, the column shows only its icons, with their names on hover and focus.
- On a phone the column lies behind the menu button and goes when something is
  chosen. It stays when the open chat is deleted, and with "Undo".
- The first Tab shows "Skip to content", on the pages with chats also "To the
  message box". After something was deleted, Ctrl+Z (on a Mac Command+Z) brings
  it back; the message with "Undo" stays until the person goes on working. It
  stays over every open panel and sheet, at every window size. It looks the same
  everywhere: what was done ("“Weekly report” deleted"), and
  below it what else is to know.
  Its width is pulled at its edge or set with the arrow keys. Both are
  remembered on this device, and the World remembers its own.
- Below 1000 px wide the column is away. The menu button at the top left ("Open
  the menu", with the number of chats that need the person) stays in view while
  the page scrolls and opens it over the page: from the top, with the places,
  then what needs the person. In a chat "Show the open chat" goes to its row. A
  choice, Back, Escape or a click beside it closes it.
- Back and Escape close what lies on top (the column, Details, a sheet, a
  choice, an app or a picture in full size) before they leave the page.
- While FLUJO does not answer, a line above every page says so within about five
  seconds, clocks and signs of work stand still, and the page goes on by itself.
- A click on a place marks it at once. When its page is not there within a
  moment, its title, its text and, in Settings, its search stand there with a
  sign of loading, and the page before is gone. FLUJO fetches the pages one after
  the other while nothing else is loading, the one under the pointer first, and
  none when the browser says that the person saves data.
- An app or a map in "full screen" stands above the column. On a phone an app
  is always a page of its own, with one row at the top that folds or closes it.
- Above the page stands what the whole FLUJO needs a person for. In Docker it
  says when it cannot see that they are at this computer ("Show the lines",
  "Turn on sign-in") and what the next update of the container takes away ("How
  to keep them"). `docs/start-here/docker.md` has the setup without both lines.
- When FLUJO cannot open, the empty page says why: it may not write in its data
  folder, with the command that helps, or it is only open for its own computer.
- The title of the window says how many chats need the person and what is open:
  "(2) Agents · FLUJO".
- `e2e/features/app-frame.spec.mjs` walks through every page at 1280 and 360 px,
  at 200 % and in all languages, and measures how quickly the page changes.

## Conventions

- Find elements by ARIA role and visible English name, or by the navigation's
  `data-tour` handles (`nav-models`, `nav-mcp`, `nav-flows`, `nav-chat` and so
  on). Never by CSS class or screen position.
- Proof is a screenshot and an ARIA snapshot of the result, named after the
  sub-feature ID it covers. If a precondition is missing, report the journey as
  not run and say which precondition. Never report it as passed by another route.
- Each entry has exactly four sections: Sub-features, How to get to it (user
  POV), Driving it with flujo-drive, Gotchas. `npm run check:feature-map`
  enforces this, and that every page in `src/app` has exactly one entry.

## Steps the release sweep can run

The release sweep (`npm run release:sweep`, see `docs/release-sweep.md`) runs
every "Driving it" bullet written like this, page by page in the order of the
feature list below, each in a fresh browser session on one throwaway instance.
Other bullets are listed as manual in its report. `npm run check:feature-map`
fails when an entry has no bullet the sweep can run.

- A command: `` `node scripts/flujo-drive.mjs open <route>` `` (also `text`,
  `aria`, `shot`), `click <route> --role ROLE --name "NAME"` or
  `fill <route> --label "LABEL" --value "TEXT"`.
- A steps list: `` `steps /route` `` (or `` `steps` on `/route` ``, or
  `` `steps` `` alone for the entry's first route), then `:` and items split by
  `,` or `;`, ending at the first full stop. Items: `click <role> "Name"` (role
  is button, link, tab, radio, switch, checkbox, menu item, option or
  combobox), `fill "Label"` with an optional `` with `value` `` (without it the
  sweep types "Release sweep check"), `expect-text "Text"`, `press Enter`,
  `` choose-file "Button" with `path/from/the/repository/root` `` (clicks the
  button and picks that file in the file dialog it opens), and
  `shot` or `aria`, which the sweep skips because it saves its own proof. A
  `steps` command with `--file` puts the list after "The steps:".
- A step file: `` `node scripts/flujo-drive.mjs steps /route --file docs/feature-map/steps/<name>.json` ``
  runs the steps in that file, which check their own results; the words after
  `→` then only describe them. Each file in `docs/feature-map/steps/` is named
  by exactly one bullet, and `npm run check:feature-map` fails on a file no
  bullet names or whose steps are not valid. It also fails on a step that looks
  for words FLUJO does not say any more; words of the data a step works with are
  marked with `"isNotOneText": true`.
- `click switch "X"` and `click checkbox "X"` mean "make sure it is on", so
  walking several entries in a row never turns it off again.
- After `→`, a leading `heading "X"`, `dialog "X"` or `"quoted text"` is
  checked. Put conditional alternatives in parentheses after it.
- `(needs …)` right after the bold label, or a `<placeholder>` in a route or
  value, marks a bullet a fresh instance cannot run. Other wordings of a
  condition are not understood: the sweep runs that bullet and fails.
  `npm run check:feature-map` rejects asides that start with "only", "requires",
  "if", "when" or "unless".
- The sweep never presses "Send", "Update now", "Delete permanently", the
  sign-in or workspace password switches, or "Public" / "Local Network".

## First-use journey

`npm run journey:first-use` walks the path a new user takes, in one browser
session on a throwaway instance: Home → connect an AI by hand → test it (with
its tool round-trip) → inspect the built-in `filesystem` app and test one tool →
build an agent on its page and open its chat → run it with "Ask first" and
allow the call → open the steps it took → call the agent through `/v1`
→ expose the app and call it through the MCP proxy from an outside MCP client.
It starts a free local stub model (`scripts/first-journey/stub-model.mjs`), so
no account or key is needed; a pass proves the wiring, not the quality of a
real AI. Each stage saves a screenshot and an ARIA snapshot, plus
`report.json` (seconds per stage, where it stopped, errors on the page), under
`first-journey/<viewport>/` in the evidence folder. `--viewport 390x844`
checks the phone layout. A failed stage stops the run and saves
`<stage>-failed.png`.

Without a running `launch` instance it starts its own FLUJO from the production
build (run `npm run build` first) on a fresh data folder with the memory capped
at 4 GB, and stops it and deletes the folder at the end. Then the run also fails
on a crash on the page or when the whole path takes longer than 15 minutes, the
target for a newcomer. The `First-use journey` job of `verify-full.yml` runs it
this way on desktop and phone screens and keeps the evidence. On a `launch`
(dev mode) instance, warm the pages first (`warm models mcp flows chat`); dev
mode needs about 8–10 GB for this many pages, otherwise Next restarts itself
mid-run and the loading stage fails with `ERR_CONNECTION_REFUSED`.

## Tool approval journey

`npm run journey:tool-approval` checks when a chat asks before it uses a tool (#1284) the way a
person uses it, with a local stand-in model and a local stand-in for Anthropic's
service: "Don't ask", "Ask first" and "Ask when it matters", mixed decisions on
several calls, "Always allow here" and taking it back, each chat's own choice, a
freer choice while a call waits, reload and double click, Stop, a failed save, a
sub-flow's wait in the parent chat and in the approval inbox, keyboard use, a Claude
subscription model and a paused automation. It always starts its own FLUJO from
the production build and removes it afterwards. Evidence lands in
`tool-approval-journey/`. The steps are listed in [Chats](talk.md)
(`talk-tool-approval`).

## Files journey

`npm run journey:files` checks that what an AI does to a folder comes back, the way a
person sees it: with a local stand-in AI and an ordinary folder without git, the AI
writes, overwrites, moves and deletes files, one of them with a command, without a
question. One file comes back from "Details", "Files", FLUJO is started again, and
"Go back to here" brings back the rest. A file changed since stays with the earlier one
beside it, a PDF reads as its text, and a file FLUJO cannot keep asks before it is gone
for good. It always starts its own FLUJO from the production build and removes it
afterwards. Evidence lands in `files-journey/`. The steps are listed in
[Chats](talk.md) (`talk-places`).

## Human step journey

`npm run journey:human-step` checks a step that waits for a person (#1095) the
way a user meets it, with the same free local stand-in model: add a step that
asks a person in the list and a way after its no on the map, run Draft →
Review and edit → Send in the chat and answer the card, then answer a Fill-in step at phone width with wrong
answers first and open the conversation again. Like the first-use journey it
drives a `launch` instance while one runs, or else starts its own FLUJO from the
production build and removes it afterwards. Evidence lands in
`human-step-journey/`. The steps are listed in [Agents](agents.md).

## Meetings journey

`npm run journey:meetings` holds two meetings the way a person does, on two
throwaway FLUJOs from the production build that are linked to each other, with
the free local stand-in model: it opens the panel "Meeting" on the other machine
from the page Machines, chooses an agent with memory and AIs of both, follows the
meeting from the first machine until it is over, opens it again, and then brings
an agent of the other machine into a meeting on this one. `--proof-dir <folder>`
keeps the pictures. The steps are listed in [Meetings](meetings.md) and
[Machines](fleet.md) (`fleet-meetings`).

## Step files and the two-person journey

`npm run journey:feature-steps` (after `npm run build`) runs every step file
the entries name, each on its own throwaway FLUJO from the production build, in the
order of the feature list, so no check sees what another one left behind. A bullet marked `(needs …)` gets its precondition from
`scripts/feature-steps/setups.mjs` first (the local stand-in model, a launch
setting such as `NODE_EXTRA_CA_CERTS`, saved agents, one with memory, a package
from a local stand-in registry); the run fails when a step file needs
something no setup provides. Each check saves a screenshot and an ARIA
snapshot, plus `report.json`, under `feature-steps/` in the evidence folder.

`npm run journey:multi-user` checks several people on one FLUJO: the HTTP and
browser checks of `scripts/check-multi-user.mjs` on one fresh FLUJO, then a
team in two browsers at once on another (sign-in turned on in Settings, a
person added, a team with a team workspace and an agent, both editing it,
what both change is put together, "Versions" says who changed what, copying into
the team, asking the app FLUJO before and after an admin started it, pressing
every button a member is offered, losing the right to write in the middle of a
sentence and getting it back, opening every page as a viewer, removing a member,
sign-in turned off again). Evidence goes to `multi-user/`.

The `Feature steps and several people` job of `verify-full.yml` runs both on the production
build; `scripts/workflow-contract.mjs` refuses removing, skipping or
narrowing them.

## Scripted pilot

`npm run pilot:scripted` (after `npm run build`) plays three first-time users
(desktop, laptop and phone-sized windows) through the day-one tasks of the
pilot's [tester guide](../pilots/product-fit/tester-guide.md). Each one gets
its own fresh FLUJO with an empty data folder and a local stand-in model
(`scripts/scripted-pilot/pilot-model.mjs`) that lists the allowed folders,
reads the practice note and quotes its receipt phrase. Every task has a fixed
rule: its result shows on screen within its time limit and no red error
message appears. It ends with Help → "Create report" and
checks that the report counts the tester's work and holds nothing private. It
writes `result.md` in plain language, `result.json`, each tester's diagnostic
report and a screenshot and page snapshot per task, and exits with 1 when any
task fails. The anonymous usage pulse goes to a local stand-in
(`scripts/scripted-pilot/pulse-collector.mjs`), never to the real collector.
The broad CI run (`verify-full`) runs it on Linux and Windows.

## Lots of data

`node scripts/flujo-drive.mjs seed --size little|much|huge [--seed N]` fills
the running throwaway FLUJO: a new person after a week, a heavy user after a
year, or 10,000 chats of which one has 100,000 messages. The same number and
day (`--today`) give the same data. It writes through FLUJO's own stores
(`scripts/lots-of-data`), so a new kind of thing or a new state belongs there
too. It never touches a data folder that `flujo-drive` did not make.

`node scripts/lots-of-data-acceptance.mjs` starts the production build with the
huge data, opens every page at 1440 px and 390 px, works in the longest chat
and opens the busiest pages again while twenty answers arrive. It writes
`results.md`, `results.json` and a screenshot of each page to the evidence
folder (`--size`, `--only /chat,/flows` and `--out DIR` change what it does).
It fails when a page or a step in the chat fails, lets the person wait for more
than 5 seconds (one second for a place or a word in the longest chat), stops for
more than a tenth of a second in an answer of five million letters, blocks
the server for more than a second, moves what is on a page while it opens (a
layout shift above 0.1), or when the page holds more than 400 MB of the longest
chat or more and more of it. Compare every other number with an
earlier run on the same computer.

## Features

The order below doubles as the sweep order for a broad "did we break the app" pass.

- [Start](home.md): "What should we do?", the message box, what waits for you and what works, and the first steps of a new FLUJO.
- [AI models](ai-setup.md): connect and manage the AI models every agent uses.
- [Apps](connected-apps.md): add apps (MCP tool servers) that give agents extra abilities.
- [Views of apps and the dashboard](app-views.md): the pages apps bring, beside a chat, in windows and as tiles of the dashboard.
- [Agents](agents.md): the list of all agents, making a new one, and the page of one agent.
- [Chats](talk.md): chat with an AI or a saved agent: the list, the talk, the message box, the setup and the details.
- [Machines](fleet.md): every computer FLUJO works with, what it does and what it has; add computers, rent machines, watch the AI teams.
- [Automations](automations.md): agents that work by themselves, as a list, over a day and as a map (also at `/executions` and `/waves`).
- [Meetings](meetings.md): several agents discussing a question in rounds.
- [Agents with memory](personas.md): agents that stay, remember and work on their own tasks.
- [Templates for agents](roles.md): written descriptions an agent starts from.
- [Packages](packages.md): install agents other people made, and share your own.
- [Connected chats](chain-chat.md): which chats have helpers, and the map of a chat with all chats of its helpers.
- [Usage](statistics.md): what is left of each plan, what was spent, and what each AI, agent and app did.
- [World](world.md): a full-screen, playful front door with an animated companion.
- [Improve agents](improve-agents.md): test better instructions on examples, use them, go back.
- [Help](help.md): ask FLUJO, short guides, the tour, reporting a problem, addresses for other programs.
- [Settings](settings.md): six groups and one search for everything that holds for the whole FLUJO.
- [FLUJO on the phone](phone.md): the address to scan, the home screen, a secure address for messages.
- [Owner login](owner-login.md): signing in when owner sign-in is set up for remote access.
