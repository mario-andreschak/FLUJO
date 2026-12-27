---
name: verify-flujo
description: Check a FLUJO change in the running app the way a user would, and capture proof (screenshots, accessibility snapshots). Use after changing anything a user can see or do in FLUJO, when asked to "verify", "test it in the app", "show it works", or before saying a UI or flow change is done.
---

# Verify FLUJO in a throwaway instance

Run your change in a throwaway FLUJO, use it the way a user would, and keep proof.
`docs/feature-map/` says what each page offers and how to drive it. Never use the
everyday FLUJO on port 4200: it holds real chats and serves the MCP proxy.

Adapted from `create-verification-skill` in Lauren Tan's pstack (MIT,
https://github.com/cursor/plugins/tree/main/pstack).

## Launch

Run every command from the repository root, with Node 22.23+ and this
checkout's own `npm ci`.

```
npm run build:mcp                          # optional: launch builds missing built-in tool servers itself the first time
node scripts/flujo-drive.mjs launch        # free port, new empty data folder (dev mode)
node scripts/flujo-drive.mjs warm          # compile every page once (dev mode); takes several minutes
node scripts/flujo-drive.mjs launch --mode start   # or: the production build, for long checks
```

Pick the mode by how much you will walk:

- **Many pages, a journey, a sweep, or anything that runs a long time:**
  `node scripts/flujo-drive.mjs launch --mode start`. It runs the production
  build, which stays small however many pages you open. It reuses `.next` when
  nothing it is built from changed since and runs `npm run build` first
  otherwise (it says which). `warm` is not needed.
- **A quick look at the one page you are changing:** plain `launch` (dev
  mode). Pages compile on their first visit and update as you edit, but dev
  mode keeps every page it compiled, so an instance that walks many pages
  grows to 8–10 GB and slows a shared machine for everyone (#1562).

`doctor` shows the instance's memory and says when it has grown past a fifth
of this computer's memory; restart it then, or switch to `--mode start`.

`launch` returns only once `/api/cwd` answers and the home page renders. On
failure it prints the end of the server log. One instance per checkout, so
agents in other worktrees keep theirs; `--port` and `--data-dir` pick them
yourself. Without `warm`, the first visit to a large
page can take minutes while dev mode compiles it. `warm` with routes
(`warm flows chat`) compiles only those.

A fresh instance is not empty: it has the built-in agent "FLUJO" and four
built-in apps, but no AI model, so anything that needs a reply from a model cannot pass.

A page that is empty or holds three things says little about one somebody has
used for a year. When you change anything that shows a list, a chat, a name or
a number, look at it with data too:

```
node scripts/flujo-drive.mjs seed --size much      # little, much or huge; restarts the instance on the data
```

It holds chats, tickets and connected apps in every state, names that are hard
to show (seven languages, right to left, a 200-letter word) and stand-in AI
models that answer, so chats can be sent; the agents named "Talk to
stand-in-…" pick how the AI behaves. Not in it, so make them yourself when your
change touches them: a machine that is switched on, a meeting that is running,
packages, a second workspace, more people. To measure every page with huge data, see "Lots of data" in
`docs/feature-map/README.md`.

Antigravity runs on stand-ins in every `launch` (`scripts/agy-standin-preload.cjs`):
no agy on this computer runs or is updated, Google's installer is refused, and
the Google account always shows "not signed in". Never pass `--real-agy` in a
check: it starts the person's own agy, which can update it and use their Google
sign-in. To run a Gemini API key model on a real agy, set `FLUJO_STANDIN_AGY` to
a checked copy of agy (see docs/features/models/antigravity-runtime.md).

A throwaway FLUJO has a home folder of its own, so it finds nobody's sign-in to
ChatGPT or Claude and cannot use up anybody's plan. Never pass `--my-sign-ins` in
a check: only the person at the computer may let it use their own.

## Doctor

```
node scripts/flujo-drive.mjs doctor
```

Read-only. It checks that the process this tool started is alive, the API
answers, a page renders, the data folder exists and the instance was started
from this checkout. Run it first whenever something looks wrong. A failed check
means you fix the instance, not the test.

## Drive

Find the area in `docs/feature-map/README.md`, then follow its "Driving it"
steps. One-off commands:

```
node scripts/flujo-drive.mjs open flows
node scripts/flujo-drive.mjs click flows --role button --name "New agent" --then-shot agents/new-agent.png
node scripts/flujo-drive.mjs aria models --out ai-setup/first-load.yml
```

Each one-off command is a new browser session. For a journey, write the steps
to a JSON file and run them in one session. This one was run against a fresh
instance:

```json
[
  { "do": "click", "role": "link", "name": "Agents" },
  { "do": "expect-text", "text": "New agent" },
  { "do": "shot", "out": "agents/agents-list.png" },
  { "do": "aria", "out": "agents/agents-list.yml" }
]
```

```
node scripts/flujo-drive.mjs steps chat --file journey.json
```

For anything on the path a new user takes (Home, AI models, Apps,
the page of an agent, Talk, `/v1`, the MCP proxy), also run the whole first-use
journey. It brings its own free stub model, so the reply steps can pass. It
drives your `launch` instance while that runs; otherwise it starts its own
FLUJO from the production build (4 GB memory cap) and removes it afterwards:

```
npm run build && npm run journey:first-use      # add --viewport 390x844 for the phone layout
```

For a broad "did anything break" pass over every page, run the release sweep
(`npm run release:sweep`, `docs/release-sweep.md`): it walks every feature map
step it can run on the launched instance and writes one report with proof of
each failure.

Step kinds are `goto`, `click`, `fill`, `press`, `wait-for`, `expect-text`,
`expect-no-text`, `drop-file`, `choose-file`, `shot` and `aria`. `click`, `fill` and `wait-for` find visible elements by
ARIA role and English name (part of the name is enough). `drop-file` drags the
local `file` onto the element named by `role` and `name`; `choose-file` clicks
that element and picks `file` in the file dialog it opens. `expect-text` waits
for text a user can see, so screen-reader-only text does not count;
`expect-no-text` waits until that text is gone (for example "Reading…"). Never use
CSS classes or screen positions. Add `--viewport 360x800` to check the phone
layout.

More kinds: `scroll-to` scrolls until the element named by `role` and `name` is
in view, for lists that load more while scrolling; `select` picks `option` in the dropdown labelled `label` (a native
select or a list that opens on click); `check` and `uncheck` make sure a
checkbox or switch is on or off; `expect-state` waits until the element named
by `role` and `name` is `checked`, `unchecked`, `disabled`, `enabled`, `filled`
or `empty`. Any step that finds an element, and `expect-text`/`expect-no-text`,
can take `"within": { "role": "dialog", "name": "Delete “bash”?" }` to look
only inside that part of the page (agent and app cards are `article`s named
after the agent or app; `main` is the page without the list of chats at the left
and needs no name). `"exact": true` matches the whole name. A `click` or
`press` normally waits until the page is quiet (no loading spinner, up to a
minute) before the next step; give it `"settle": false` to watch something it
starts while it runs, such as a tool's live output.

A check that has to keep running belongs in a step file in
`docs/feature-map/steps/`, named from its feature map bullet; then
`npm run journey:feature-steps` and the release sweep run it, and CI runs it
on every broad qualification. Never leave steps for a person in an issue.

Changed a feature map entry? Run `npm run release:sweep -- --only <entry>`
on your launched instance before you push. A fresh FLUJO has no runs, chats or
triggers, so a bullet that clicks something only data makes appear fails there:
mark it `(needs …)` right after its bold label (#1533, #1534).

Every command waits until FLUJO's "Opening your workspace" screen is gone, and
stops with the on-screen message if FLUJO shows an error or sign-in screen
instead. It prints page errors and console errors at the end; treat a new one
as a failure of your change.

Things that trip up a run:

- Below 1000 px wide the left column is behind the menu button ("Open the
  menu"). The default 1280 x 720 shows it beside the page.
- On a fresh instance the guided tour opens by itself on the home page and its
  popup blocks clicks. Start journeys on another page, or click "Close tour"
  first.
- Git Bash turns an argument that starts with `/` into a Windows path. Write
  routes without the slash (`flows`, `roles/new`) or run from PowerShell; the
  driver stops with a hint if it gets a rewritten path.

## Evidence

Relative `--out`, `--then-shot` and `--then-aria` paths are saved under
`flujo-drive/evidence/` in your own cache folder (`%LOCALAPPDATA%` on Windows,
`~/.cache` elsewhere; `FLUJO_DRIVE_HOME` moves it), outside the repository (see
Repository hygiene in AGENTS.md). Good proof:

- follows the real user path, not internal APIs or test-only routes;
- shows the action and the result: a before and after screenshot, plus an
  ARIA snapshot of the result;
- checks side effects in a second view, for example reopening the page after a
  save;
- names the feature map sub-feature ID it covers.

If a precondition is missing (for example no model is set up), report the
journey as not run and name the precondition. Never weaken the journey until it
passes.

## Cleanup

```
node scripts/flujo-drive.mjs stop
```

Stops only the process tree this tool started from this checkout and deletes
the data folder it created. Evidence stays. Never stop node or FLUJO processes
by name, and never delete other `flujo-drive-data-*` folders in the temp
folder: they belong to other agents' instances. Run `stop` after a failed
attempt too.

## Keep the map honest

When your change adds, renames or removes something a user can see, update the
matching file in `docs/feature-map/` in the same pull request.
`npm run check:feature-map` fails when a page has no entry or an entry points at
a page that no longer exists.
