# Antigravity CLI setup and catalog

FLUJO uses Google's official `agy` program, unchanged. It talks to it the way
Google offers for other apps: `agy acp`, the
[Agent Client Protocol](https://agentclientprotocol.com) mode, the same way
other editors such as T3 Code use it. There is no separate `flujo-agy`
program and no hand-kept model list.

FLUJO needs **agy 1.5.22 or newer** in the 1.x series. It finds agy on its own
(on Windows it checks `%LOCALAPPDATA%\agy\bin\agy.exe` before PATH, so a
terminal restart is not needed). When agy is missing, FLUJO runs Google's
official installer. When agy is an older 1.x, FLUJO runs Google's installer
once to update it; if it is still too old, Test it says to run `agy update`.
This is the same agy you use in a terminal, so it is updated there too; the
Antigravity setup says so. To keep your version, set agy's own switch
`AGY_CLI_DISABLE_AUTO_UPDATE=true`, or `FLUJO_ANTIGRAVITY_AUTO_UPDATE=0`, for
FLUJO: it then never updates agy, and Test it says to run `agy update` when
it is too old. An agy with a newer major version (2.x) is refused with "update
FLUJO".

An Antigravity model works in one of two ways:

- **With a Gemini API key.** Paste the key into the model. Nothing else is
  needed. The key stays on the computer running FLUJO and goes only to the agy
  FLUJO starts for that key, as its `GEMINI_API_KEY` environment variable
  (Google's documented way to give agy a key). Each key gets its own agy, never
  shared with another key or with the Google account, so other programs of the
  same operating-system user could read it there, as with any key in an
  environment variable.
- **With your Google account.** Leave the key empty and sign in to Google in
  AI models (see [Signing in](#signing-in-to-google)). agy keeps the sign-in
  itself.

## How FLUJO runs agy

- FLUJO starts one long-running `agy acp` for the Google account, and one for
  each Gemini API key in use. agy starts one worker process for each open
  conversation. In FLUJO's tests on Windows each worker used about 140 to
  160 MB of memory, and the long-running agy about 240 MB.
- Each of these has its own private agy folder under FLUJO's data folder
  (`antigravity/account` and `antigravity/key-<id>`). The folder name for a
  key is a one-way scrypt hash of the key, salted with this installation's own
  secret; the key itself is never written to disk by FLUJO.
- A conversation that has finished its turn stays open for up to ten minutes,
  so the next message is answered without starting anything. How many stay
  open depends on this computer's memory (one for every 2 GB FLUJO may use,
  at least one); under memory pressure the oldest closes first. A new
  conversation waits for memory instead of failing, until the run's own time
  limit. agy itself stops ten minutes after its last conversation closed.
  Closing loses nothing: the next message reopens the conversation.
- agy's automatic updates are turned off while FLUJO runs it, and so is its
  usage reporting (`--disable-telemetry`).
- FLUJO tells agy who it is: `FLUJO`, with FLUJO's version.

agy only gets FLUJO's tools. FLUJO's private agy settings use an agent with no
built-in tools (no file reading or writing, no commands, no browsing, no
sub-agents), keep every tool asking before it runs, and pin agy's default mode.
If agy still tries a tool of its own, or a tool of another server, FLUJO stops
the turn with "Antigravity CLI attempted an unbound native tool." agy
runs its own agent, with its own tools, when it cannot use FLUJO's, and does not
say so. FLUJO therefore puts a sign into the private agy folder that agy lists
only for its own agent, and sends nothing to an agy that lists it. When agy
lists nothing at all within two seconds, FLUJO goes on and relies on stopping the
turn at the first tool that is not FLUJO's. Before a
FLUJO tool runs, agy asks; FLUJO answers that request itself and then shows its
own approval card as usual, so **Ask first** works the same as
for other models. agy 1.5.22 offers FLUJO's tools to the model one by one;
newer releases (1.5.26) offer them through one general tool call, so FLUJO
also lists its tools in the first message of each conversation.

A turn has no time limit: it runs as long as agy keeps working, like Claude and
Codex turns. Starting agy and opening its session may take up to five minutes.
Stop ends a turn at once; agy keeps running for the next one.

## Signing in to Google

The box **Google sign-in for Antigravity** sits under **Add an AI →
Google Antigravity** and in the connection of an Antigravity model without an API
key.

1. Under **Add an AI** it offers **Sign in with Google**, and below it "I am
   signed in" for a sign-in that is already there. Nothing starts agy before one
   of them is pressed. In the connection of a saved model it says "Checking the
   Google sign-in of Antigravity on this computer…": this is the model list
   loading; it starts agy on the Google account.
2. "Signed in to Google through Antigravity on this computer." means you are
   ready. **Sign out** signs agy on this computer out of Google (it asks once
   more first).
3. "Antigravity is not signed in to Google on this computer." offers **Sign in
   with Google**. FLUJO starts Google's own sign-in, `agy acp --login`, and
   shows the Google link agy prints. Choose **Open Google sign-in**, sign in
   with your Google account, copy the code the Antigravity page shows, paste it
   into **Code from the Antigravity page** and choose **Finish sign-in**. If a
   browser opened on the computer running FLUJO and you finished there, choose
   **Finish sign-in** without a code. The link works for five minutes,
   counted down from the server's answer so a wrong clock in the browser does
   not matter; **Cancel**, closing the form or starting again ends it. A link
   that ran out disappears and the box says to start again.
4. If Google wants a plan or a verification for the signed-in account, the box
   says so, links Google's plans page where that helps, and offers both **Sign
   in with Google** (to try again once that is done) and **Sign out** (to
   switch to another Google account). After a suspension it shows Google's
   appeal form, says to choose **Test it** once Google restored access, and
   offers only **Sign out**.

What FLUJO does and never does with the Google sign-in:

- agy owns the sign-in. FLUJO never reads, copies, refreshes or sends your
  Google sign-in, and it never contacts Google about it: the only thing FLUJO
  itself fetches from Google is the official agy installer (see above). It only shows Google's
  link (after checking that it really is Google's sign-in link) and hands the
  code you paste to agy, once. The code and the link are never logged or
  stored.
- Signing out uses agy's own sign-out.
- If agy keeps its sign-in in the operating system's credential store, a
  sign-in you already made with your own `agy` may be picked up, and signing
  out in FLUJO also signs your own `agy` in a terminal out.
- With several people on FLUJO, only the person the sign-in belongs to (the
  first admin) may sign in or out. Everyone else uses a Gemini API key.
- A sign-in or sign-out first stops Antigravity chats and flows that still run
  on the sign-in: they get up to 2 minutes to finish their turn, then they are
  stopped. The box says so, and its spinner can last that long. Runs that start
  meanwhile wait until the sign-in or sign-out is done.
- agy has no setting that stops it from opening a browser. On a desktop that
  is not signed in, a check of the sign-in (**Use**, "I am signed in" or
  **Test it**, the model list of a saved model, a turn or a sign-out) can make agy open Google's sign-in page in a browser on the
  computer running FLUJO by itself. FLUJO waits at most 30 seconds for agy's
  answer, then says Antigravity is not signed in, and that a sign-in page that
  opened by itself can be closed. Use **Sign in with Google** in the box instead.
- FLUJO therefore does not start agy on the Google account by itself. After a
  start, **AI models** only says that Antigravity is on this computer; **Use**
  finds out whether it is signed in.
- When a run finds that nobody is signed in, FLUJO stops trying until you act:
  runs without a key say to sign in, and agy is not started again in the
  background. **Use**, **Test it** or a sign-in tries again. After a restart
  the next run tries once more; lists of models do not.

Sign-in must happen for the operating-system user running FLUJO on that
computer. A sign-in on another computer does not help a remote server or a
container. For servers, schedules and anything shared, use a Gemini API key.

## Staying within Google's terms

An Antigravity model without an API key runs on the Google sign-in of agy on
the computer running FLUJO. Section 6 of Google's
[Antigravity terms](https://antigravity.google/terms/) and its
[FAQ](https://antigravity.google/docs/faq) allow running the unchanged
harness, also headless or as a tool or subagent that another harness calls.
They forbid using Antigravity credentials directly inside other software, using
the harness as a plain model for an outside agent loop, and sharing one
person's access between several people. A violation can suspend Antigravity
access, with a way to appeal. Google's appeal form adds that each account can
appeal once and that a repeat violation is permanent.

What FLUJO does: it runs Google's own, unchanged agy through the interface
Google names for other apps (ACP), as an agent with FLUJO's tools. It never
touches the sign-in (see above), never calls Google's services itself (it only
downloads Google's official installer), names itself
honestly, and turns agy's usage reporting off. On top of that, four guardrails
protect the sign-in:

1. **No other apps.** Another app may not use such a model, directly or
   through a flow. `/v1/chat/completions`, `/v1/messages` and `/v1/responses`
   answer `model-<name>`, `policy/<name>` and `flow-<name>` with HTTP 403
   (code `antigravity_sign_in_not_for_outside_apps` on `/v1/chat/completions`
   and `/v1/responses`) before agy starts, and say to add a Gemini API key or choose another model.
   For `flow-<name>` this covers every request without `metadata.flujo`, which
   FLUJO's own chat sets: chat apps, coding agents such as Cline, Roo
   Code, Claude Code or Cursor, and Persona targets. Sub-flows and background
   workers of such a run follow the same rule. `metadata.flujo` is a label FLUJO
   trusts, not a check: FLUJO ignores it when a web page of another site sends
   it, but cannot tell a program on this computer that sends it on purpose from
   its own chat; such a program would run on the sign-in against Google's
   terms. `/v1/models` does not list such
   models, nor fallback policies made only of them; other policies skip those
   members for outside apps (route receipt `needs_api_key`). An MCP server that
   asks for sampling gets the same refusal. A flow that another harness calls
   as a tool, through `/mcp-flows` or the FLUJO MCP server's `execute_flow`,
   keeps using the sign-in, because the terms allow calling Antigravity as a
   tool or subagent from another harness. Your own flows, chats, schedules and
   triggers in FLUJO keep using it.
2. **One person.** With [several people on FLUJO](../../guides/multi-user.md),
   only the first admin (the person who turned on sign-in for several people)
   may run Antigravity without an API key, sign it in or sign it out, and
   automatic work (schedules, triggers, Personas) only in that person's own
   workspace. Everyone else adds a model with their own Gemini API key, for
   example a copy of this one, and uses that: a model in a team workspace is
   shared, so a key added to it would be used by everyone, the first admin too.
   While that admin is turned off, nobody uses the sign-in; it never passes to
   the next admin. A worker serves the one owner of its workspace. With one
   person on FLUJO nothing changes.
3. **At most four runs at once.** Four is FLUJO's own choice for one person's
   use: a few chats and flows can run side by side, and no burst of runs opens
   on one Google account. More (parallel chats, sub-flow workers, parallel
   handoffs, background sub-flows) wait in order; the chat shows "Waiting for a
   free Antigravity run on this Google account". Stop ends the wait, and the
   five-minute run limit starts only when the run starts. A run that a tool
   call of another Antigravity run starts (for example a sub-flow) uses its
   parent's place, because the parent waits for it. When one turn starts
   several such runs at once, they take turns on that place or take a place
   that comes free first, ahead of runs that started on their own. A
   background sub-flow outlives the tool call that starts it, so it waits for
   a place of its own. Every ending frees the place, so the queue empties on
   its own as runs finish. Open conversations that wait for the next message
   hold no place.
4. **Stop after a suspension.** When Google answers with its suspension
   (`403 PERMISSION_DENIED`, reason `TOS_VIOLATION`, "This service has been
   disabled in this account for violation of Terms of Service"), FLUJO shows
   Google's own words, the appeal form, and what to do. While access is
   suspended it starts no more runs with the sign-in, also not from automatic
   work; fallback policies skip the model (route receipt `suspended`). Take
   Antigravity models without an API key out of automatic flows until access is
   back. FLUJO shows the appeal link from Google's error, or else the form
   Google names for Antigravity appeals,
   <https://forms.gle/hGzM9MEUv2azZsrb9>; open it once while signed in to the
   affected account. Before you use the sign-in again, check what led to the
   suspension (other apps, other people, many runs at once): the appeal form
   says a second violation is permanent. When Google has restored access,
   **Test it** on the model runs despite the stop and lifts it when it
   works. Restarting FLUJO also lifts it. Signing in or out is not blocked by
   the stop.

No timer in FLUJO starts agy. It runs for a model turn (also in scheduled
flows), for **Test it**, for a sign-in or sign-out you start, and for the
model list, which the editor loads only when it opens, after a sign-in or
sign-out, and when you choose **Load the list again**.

For shared, automated or outside-app use, give the model a Gemini API key from
[Google AI Studio](https://aistudio.google.com/apikey): Google's FAQ names an
API key as the way to connect other software to Gemini models. None of the
limits above apply to it.

## Model list

The model editor and guided setup ask agy which models it offers, for the
Google account or for the chosen key. These are the models of the installed
agy, not a FLUJO list and not the Gemini REST catalog (the **Gemini (Native)**
connection queries that one). Availability can differ between the account and
a key, and between agy versions; update agy with `agy update` when Google adds
models, no FLUJO change needed. The list is cached for five minutes per agy
version, Google account or key, and sign-in; a sign-in or sign-out always
loads it again. A list that fails briefly is tried once more; if it still
fails, the last list for the same agy version and key (up to a day old) is
shown and marked as earlier. Sign-in problems are never hidden this way: they
show **Sign in with Google**. Without any earlier list, the editor shows what
to do and keeps saved and custom model names; only `default` remains as a
suggestion.

## Effort

agy lists one entry per effort level, for example `gemini-3.1-pro-low`
"Gemini 3.1 Pro (Low)" and `gemini-3.1-pro-high` "Gemini 3.1 Pro (High)".
FLUJO folds these into one model, `gemini-3.1-pro`, with the levels listed for
it. The model editor's **Effort** offers exactly those levels. FLUJO sets the
model and the level on each conversation through agy's own settings and checks
that agy took them: agy may quietly lower a level when the model changes, and
FLUJO reports that instead of running on a different level. FLUJO keeps no
table of its own, so an agy update that adds or removes levels needs no FLUJO
change. Leave **Effort** empty for the model's own default. The `default`
choice and names that already end in a level (such as `gemini-3.1-pro-high`,
from connections saved earlier) keep their level and have no **Effort**
setting. If agy refuses a choice, FLUJO says which levels the model offers.

The command line `agy` 1.5.27 also accepts `--effort none`. No model lists a
`none` level over ACP (checked with agy 1.5.27 in API-key mode on Dec 9, 2026;
the Google-account list was not checked), and Google's model pages name low to
max only, so FLUJO does not offer it. A `…-none` entry in a later list folds
into its base model like the other levels and is not shown as a separate model,
and when agy refuses a level FLUJO names only the levels it offers.

## Continuing a conversation

Each conversation node keeps one agy conversation. Later turns continue it and
send only the new messages; whenever that is not possible, the turn sends the
whole FLUJO conversation into a new agy conversation. There is no setting.

- The first turn of each conversation that already existed before this version
  sends the whole conversation once.
- A changed system prompt, tool list, tool binding, model, effort or key, an
  edited or shortened history, a failed or stopped turn, or a handoff all start
  a new agy conversation on the next turn. So does a node that passes only part
  of the conversation to the model.
- FLUJO forgets a conversation's saved place before each turn and keeps it
  again only after the turn ended cleanly. A turn cut by a crash (of FLUJO or of
  agy) is therefore never continued: agy would otherwise go on with the cut turn
  by itself. For the same reason FLUJO deletes a cut turn's agy conversation
  before agy starts again, because every new agy worker would otherwise pick it
  up on its own; the next turn sends the whole conversation instead. If agy
  still does something in a conversation that no turn of FLUJO is waiting for,
  FLUJO stops and closes that conversation.
- Continuing works across a FLUJO restart: agy keeps the conversation in its
  private folder, and the next turn reopens it in a new worker.
- A second message while a turn runs is handed to agy as steering: the running
  turn takes it in instead of starting over. Usage is counted once per turn.
- One run uses a conversation node's saved place at a time. A second run of
  the same node at the same moment, or a place left locked by a crashed FLUJO,
  uses a one-off conversation with the full history; a lock whose process is
  gone heals by itself.
- FLUJO deletes the files of a conversation it will not continue, by their
  exact names; it never reads them. Files older than a day, logs older than a
  day and the private folder of a key not used for a week are removed
  automatically; the Google account's folder is never removed. The folders
  FLUJO used before this version, which could still hold a copy of the
  sign-in from a crashed run, are deleted on first use. Workspace snapshots
  include none of this.

## What you may see

FLUJO shows its own short texts, never agy's raw output (it can contain account
details). Google's suspension sentence and appeal link are the one exception.

| What happened | What FLUJO says |
|---|---|
| Not signed in | "Antigravity is not signed in to Google on this computer. Sign in under AI models → the model → Sign in with Google, or add a Gemini API key." |
| agy too old or too new, or missing a required option | Which version is needed, `agy update`, or "update FLUJO" |
| This agy version does not keep to FLUJO's limits | The version, that FLUJO sent it nothing, and to update FLUJO or choose another AI model |
| Google wants a plan, a verification or rejected the sign-in | What to do with Google |
| Key rejected, model or effort not available, quota used up, too many requests | The matching short text; FLUJO adds no retry of its own |
| Google's service or the network had a problem, agy stopped, memory was short | Try again; FLUJO starts agy again on the next run |

## Other Google integrations

FLUJO does not use Google's Antigravity Python SDK or the managed Antigravity
agent API. The SDK does not document sign-in with a Google account the way the
CLI does. The managed agent runs tools on Google's side, where FLUJO's tool
approvals and local tool bridge cannot reach, and is billed separately from a
CLI subscription. An API-key user who wants Gemini without the CLI uses the
**Gemini (Native)** connection.

## How it is checked

`__tests__/model/antigravityCliIntegration.test.ts` runs Google's official
`agy acp` with a made-up API key against a local stand-in model, so no Google
account is involved, and a proxy that refuses every connection off this
computer. It covers a FLUJO tool with approval, a handoff, Stop, a conversation
over several turns with a FLUJO restart, a crash of agy, effort levels, agy's
updater and usage reporting staying off, attempts to use agy's own tools,
hostile settings in the home folder, steering, and Google's error answers. The
`test-isolated` job runs it on Linux; the `antigravity-cli` job of
`verify-full.yml` runs it on macOS and Windows. Both download the release named
in `scripts/agy-checked-release.json` from Google and compare it with the
SHA-256 recorded there, so a new agy never turns a pull request red. The release
pre-flight in `scripts/antigravity-cli-artifact.test.mjs` follows the same rule
(`scripts/agy-test-mode.cjs`).

Google releases a new agy almost every day. The workflow **Newest Antigravity**
runs the same tests on main with Google's newest release, installed the way
FLUJO installs it, on a GitHub-hosted runner that is thrown away after the run.
It runs once a day, and again on the next push to main after Google released a
new version. When Google's installer still brings the version before, the result
says nothing and the next push asks again. When the newest release fails, it opens the issue "The newest
Antigravity version does not work with FLUJO" with the version and the failed
tests, keeps it up to date and closes it when the newest release passes. After
the fix, `node scripts/newest-antigravity.mjs raise` makes the newest release the
one pull requests are tested with; commit the changed file.

### Running it on your computer

On a developer's computer both are skipped unless `FLUJO_TEST_AGY` is set:
`checked` downloads the release above; an absolute path names an agy you checked
yourself (1.5.22 or newer, from Google's own download, compared with the SHA-512
Google publishes). `CI=1` alone never counts. The tests copy it into
their run's private `LOCALAPPDATA` (Windows) or home folder (macOS, Linux) and
refuse any other agy, so your own agy is never started or updated and Google's
installer never runs. Put an agy you name yourself in a folder of its own,
outside your PATH:

```sh
FLUJO_TEST_AGY=checked \
  node scripts/run-local-jest.cjs __tests__/model/antigravityCliIntegration.test.ts --runInBand
```

Named on its own without `FLUJO_TEST_AGY`, the Jest runner refuses the file
because it ran no test. `node scripts/verify-local.mjs --full --isolated` stops
before it starts anything unless `FLUJO_TEST_AGY` is set.

A throwaway FLUJO from `node scripts/flujo-drive.mjs launch` runs Antigravity
on stand-ins (`scripts/agy-standin-preload.cjs`): the Google account shows
"not signed in", no agy on your computer runs or is updated, and Google's
installer is refused. Set `FLUJO_STANDIN_AGY` to a checked agy for Gemini API
key models (see [the feature map](../../feature-map/ai-setup.md)).

The Google sign-in itself cannot be checked by machines: nobody may sign in to
a real person's account in a test. Unit tests check the sign-in steps against a
stand-in for `agy acp --login`. Runtime and catalog checks do not prove that an
account may use a model or has quota left; use **Test it** for that.
