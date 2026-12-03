# Antigravity CLI setup and catalog

FLUJO uses Google's official `agy` executable directly. An API-key connection
requires only a Gemini API key: FLUJO detects the CLI or runs Google's official
installer when it is missing. There is no separate `flujo-agy` installation,
package-owned executable, or pinned model catalog. On Windows FLUJO checks
`%LOCALAPPDATA%\agy\bin\agy.exe` before PATH, so a terminal restart is unnecessary.

For account mode, launch `agy` as the operating-system user running FLUJO and
complete Google's browser sign-in. Immediately after installing on Windows,
run `& "$env:LOCALAPPDATA\agy\bin\agy.exe"`. An API key skips account sign-in.
Keys stay on the backend and are passed only to the private CLI invocation.

The model editor and guided setup query `agy models` in the selected API-key or
account mode. These are the models exposed by the official CLI, not a separate
hand-maintained FLUJO list or the Gemini REST catalog. The native Gemini API
connection separately queries Google's `models.list` API with pagination.
Antigravity model availability can differ by authentication mode and CLI version.
Update the official CLI with `agy update` when Google adds CLI model support;
no FLUJO model-list edit is required. Catalog results are cached for five minutes
per workspace, CLI version, authentication mode and private credential identity.
The editor loads the list when it opens and again when you choose **Reload
models**; it never reloads the list on a timer. A timed-out
or briefly failing `agy models` call is tried once more. If it still fails, the
last list loaded for the same CLI version and key (up to a day old) is shown
and marked as earlier. Sign-in failures are never hidden this way: they show
the sign-in steps. Without any earlier list, the editor shows recovery guidance
and preserves saved/custom model IDs; only the stable `default` choice remains
as an offline suggestion.

FLUJO checks installed version and required CLI flags before use. It accepts
1.x versions from 1.3.3 onward; incompatible executables fail visibly. This is
compatibility verification, not a checksum claim about a user-managed install.
Test model names the exact problem: no CLI could be installed, the CLI is too
old (run `agy update`), the CLI is a newer major version than this FLUJO
supports (update FLUJO), or it lacks the required flags. A slow first start
after an update gets one longer attempt before FLUJO reports a broken install.
A run that fails because the account is not signed in or the sign-in expired
shows the sign-in steps, also when the CLI reports it only in its result.
Automatic CLI updates remain disabled inside active private invocations to
avoid changing the executable during a run. All invocation isolation, native
tool denial, FLUJO MCP grants, cancellation and bounded output protections remain.
The private settings pin the default agent mode: newer CLIs start in Auto mode
where it is available, and Auto mode ignores the tool approval setting.
Authenticated restricted execution still excludes Antigravity.

## Staying within Google's terms

An Antigravity model without an API key runs on the Google sign-in of the `agy`
on the computer running FLUJO. Section 6 of Google's
[Antigravity terms](https://antigravity.google/terms/) and its
[FAQ](https://antigravity.google/docs/faq) allow running the unchanged
harness, also headless or as a tool or subagent that another harness calls.
They forbid using Antigravity credentials directly inside other software, using
the harness as a plain model for an outside agent loop, and sharing one
person's access between several people. A violation can suspend Antigravity
access, with a way to appeal. Google's appeal form adds that each account can
appeal once and that a repeat violation is permanent.

What FLUJO does: it runs Google's own, unchanged `agy` (headless, as an agent
with FLUJO's tools), never calls Google itself, never sends a made-up program
name, and never signs in for you. Until the next release, each account run and
each model list load still copies `agy`'s own sign-in file into a private
folder for that run; the next release lets `agy` keep its sign-in itself
([#1478](https://github.com/mario-andreschak/FLUJO/issues/1478)). On top of
that, four guardrails protect the sign-in:

1. **No other apps.** Another app may not use such a model, directly or
   through a flow. `/v1/chat/completions` answers `model-<name>`,
   `policy/<name>` and `flow-<name>` with code
   `antigravity_sign_in_not_for_outside_apps` (HTTP 403) before `agy` starts,
   and says to add a Gemini API key or choose another model. For `flow-<name>`
   this covers every request without `metadata.flujo`, which only FLUJO's own
   chat sets: chat apps, coding agents such as Cline, Roo Code or Cursor, and
   Persona targets. Sub-flows and background workers of such a run follow the
   same rule. `/v1/models` does not list such models, nor fallback policies
   made only of them; other policies skip those members for outside apps
   (route receipt `needs_api_key`). An MCP server that asks for sampling gets
   the same refusal. A flow that another harness calls as a tool, through
   `/mcp-flows` or the FLUJO MCP server's `execute_flow`, keeps using the
   sign-in, because the terms allow calling Antigravity as a tool or subagent
   from another harness. Your own flows, chats, schedules and triggers in FLUJO
   keep using it.
2. **One person.** With [several people on FLUJO](../../guides/multi-user.md),
   only the first admin (the person who turned on sign-in for several people)
   may run Antigravity without an API key, and automatic work (schedules,
   triggers, Personas) only in that person's own workspace. Everyone else adds
   a model with their own Gemini API key, for example a copy of this one, and
   uses that: a model in a team workspace is shared, so a key added to it would
   be used by everyone, the first admin too. While that admin is turned off,
   nobody uses the sign-in; it never passes to the next admin. A worker serves
   the one owner of its workspace. With one person on FLUJO nothing changes.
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
   its own as runs finish.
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
   **Test model** on the model runs despite the stop and lifts it when it
   works. Restarting FLUJO also lifts it.

No timer in FLUJO starts `agy`. It runs for a model turn (also in scheduled
flows), for **Test model**, and for the model list, which the editor loads only
when it opens and when you choose **Reload models**.

For shared, automated or outside-app use, give the model a Gemini API key from
[Google AI Studio](https://aistudio.google.com/apikey): Google's FAQ names an
API key as the way to connect other software to Gemini models. None of the
limits above apply to it.

## Effort

`agy models` lists one entry per effort level, for example
`gemini-3.1-pro-low` "Gemini 3.1 Pro (Low)" and `gemini-3.1-pro-high`
"Gemini 3.1 Pro (High)". FLUJO folds these into one model, `gemini-3.1-pro`,
with the levels listed for it. The model editor's **Effort** offers exactly
those levels, and FLUJO passes the choice as `--effort`. The CLI turns it into
the matching thinking setting and refuses any level it does not list. FLUJO
keeps no table of its own, so a CLI update that adds or removes levels needs
no FLUJO change. Leave **Effort** empty for the model's own default. The
`default` choice and names that already end in a level (such as
`gemini-3.1-pro-high`, from connections saved earlier) keep their level and
have no **Effort** setting. If the CLI refuses a choice, FLUJO says which
levels the model offers.

## Continuing the CLI conversation

Each conversation node keeps one private CLI home, and later turns reopen the
CLI's own conversation with `--conversation <id>`, sending only the new
messages. Whenever that is not possible, the turn sends the whole FLUJO
conversation again, as a new CLI conversation. There is no setting.

- The prompt is sent only after the CLI confirms it reopened the saved
  conversation. The CLI silently starts a new conversation when the id is
  unknown, so FLUJO checks first and otherwise replays the full conversation in
  the same turn.
- A changed system prompt, tool list, tool binding, model, effort or key, an
  edited or shortened history, a failed or stopped turn, or a handoff all start
  a fresh CLI conversation on the next turn. So does a node that passes only
  part of the conversation to the model.
- The CLI reports token counts for the whole reopened conversation. FLUJO
  subtracts the counts saved after the previous turn, so usage shows each turn
  once.
- One run uses a session home at a time. A second run of the same node at the
  same moment, or a home left locked by a crashed FLUJO, falls back to a one-off
  home with the full conversation; a lock whose process is gone heals by itself.
- The copied account sign-in file is removed from the session home after every
  run. Session homes idle for a day, and one-off homes left by a crash, are
  removed automatically. Workspace snapshots exclude all of them.

Why not one long-running CLI process fed over standard input? Measured on
Windows 10 with the official CLI 1.4.8 and the local stand-in model (median of
three rounds of six turns): starting the CLI costs about 1.4 seconds per turn,
both for a full replay and for a reopened conversation, while a running process
answered later turns in about 0.16 seconds. Within one FLUJO run there is
nothing to gain: the CLI already runs the whole tool loop in one process, and
steering has to interrupt a turn, which Google's standard-input mode does not
support (it expects the next message only after the current result), so
steering restarts the CLI with the whole conversation. Across turns, a reopened
conversation survives a FLUJO restart and leaves no idle process behind.

## Other Google integrations

FLUJO does not use Google's Antigravity Python SDK or the managed Antigravity
agent API. The SDK does not document sign-in with a Google account the way the
CLI does. The managed agent runs tools on Google's side, where FLUJO's tool
approvals and local tool bridge cannot reach, and is billed separately from a
CLI subscription. An API-key user who wants Gemini without the CLI uses the
**Gemini (Native)** connection.

## How it is checked

`__tests__/model/antigravityCliIntegration.test.ts` runs Google's official
`agy` with a made-up API key against a local stand-in model, so no Google
account is involved. It covers tool isolation and approvals, cancellation,
hostile settings files, a conversation over several turns with a FLUJO
restart after a crash in between (the model still answers from turn one, each
turn's usage is counted once, an edited earlier message starts over), and
effort: for every model the CLI's own refusal must name exactly the levels
FLUJO derived, and each level of one model must reach the model request. The
main `test` job runs it on Linux; the `antigravity-cli` job of `verify-full.yml`
runs it on macOS and Windows after installing `agy` with FLUJO's own installer.

Runtime and catalog checks do not prove model entitlement or quota for a real
account. Use Test model to verify the selected model and FLUJO tool path.
