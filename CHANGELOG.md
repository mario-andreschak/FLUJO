# Changelog

## [Unreleased]

### Changes you may notice since 3.48.4

Most flows behave as before. Three things changed on purpose, in 3.48.5 and 3.48.6:

- A step can only use its own tools. A model that called a tool only an earlier step offered could run it. It now gets an error back and the run goes on. If a flow relied on this, connect the tool to the step that uses it.
- A real tool call in a Static node now follows Require Tool Approval. With approval on it waits for a person, where it used to run at once. With approval off nothing changes. An automation set to fail when approval is needed now fails at such a node, and one set to run tools automatically runs as before.
- Conditions can now sit on edges that leave a Start or a Static node. A flow with such a condition goes back to its Start node on every message. Existing flows are not affected, because these conditions were refused before.

### Antigravity

- Use your Google sign-in only the way Google allows (#1478). An Antigravity model without an API key runs on the Google sign-in of the computer's `agy`, and [Google's terms](https://antigravity.google/terms/) can suspend Antigravity access when other software uses that sign-in as a model or several people share it. Google's appeal form says a second violation is permanent. A Gemini API key on the model is not limited by any of this.
  - Other apps no longer get such a model, also not through a flow: `/v1/chat/completions` answers `model-<name>`, `policy/<name>` and `flow-<name>` requests from other apps with 403 `antigravity_sign_in_not_for_outside_apps` before `agy` starts, `/v1/models` leaves the model out, fallback policies skip it for outside apps, and MCP sampling refuses it. Your own flows and chats keep using it, and so do flows that another program calls as a tool through `/mcp-flows`.
  - With several people on one FLUJO, only the first admin may use it, and automatic work only in that admin's own workspace. Everyone else adds a model with their own Gemini API key, for example a copy of this one.
  - At most four Antigravity runs use the sign-in at once, sub-flows included: a sub-flow uses the place of the run that started it. More wait their turn, and the chat shows "Waiting for a free Antigravity run on this Google account".
  - When Google suspends the account, the error shows Google's own message, the appeal form and what to do, and FLUJO starts no more runs with the sign-in, also not from schedules, until Test model works again or FLUJO restarts. The model editor shows the same reason instead of a general hint.
  - The model editor no longer starts `agy` every minute to reload the model list; it loads the list when it opens and with "Reload models".
  - The unused `packages/antigravity-cli` wrapper is gone; FLUJO runs Google's own `agy`.
- Sign in to Google for Antigravity right inside FLUJO, and let `agy` keep the sign-in itself (#1478). FLUJO no longer copies `agy`'s sign-in file for each run, or reads it at all. In AI Setup, the new **Google sign-in for Antigravity** box (in the wizard and in the form of a model without an API key) shows whether Antigravity on this computer is signed in, and offers **Sign in with Google**: FLUJO starts Google's own sign-in in `agy`, shows Google's link, and passes the code you paste back to `agy`. **Sign out** uses `agy`'s own sign-out, and is also there when Google wants a plan or a verification or has suspended the account, so you can switch to another Google account. Signing in or out first stops Antigravity chats and flows still running on the sign-in, within 2 minutes. There is nothing to run in a terminal and no "I completed sign-in" box anymore. With several people on FLUJO, only the first admin may sign in or out. See [Signing in to Google](docs/features/models/antigravity-runtime.md#signing-in-to-google).
- Talk to `agy` the way Google offers for other apps: `agy acp` (the Agent Client Protocol), as T3 Code does, instead of starting a new `agy` for every model turn. One `agy` per Google sign-in or Gemini key keeps running while it is used and stops ten minutes after its last conversation; each open conversation gets its own worker (about 150 MB of memory each in our tests), as many as this computer's memory allows. A second message during a turn now steers the running turn instead of starting it over, and Stop no longer has to end `agy`.
  - FLUJO needs `agy` 1.5.22 or newer now. It updates an older 1.x once with Google's own installer; otherwise Test model says to run `agy update`. That is the same `agy` you use in a terminal. With `AGY_CLI_DISABLE_AUTO_UPDATE=true` or `FLUJO_ANTIGRAVITY_AUTO_UPDATE=0`, FLUJO never updates it.
  - `agy` has no setting against opening a browser: on a desktop that is not signed in, a sign-in check can open Google's sign-in page there by itself. FLUJO waits at most 30 seconds for it, then says "not signed in" and does not start `agy` again until you act.
  - The first turn of each existing Antigravity conversation sends the whole conversation once; later turns send only the new messages again.
  - FLUJO names itself to `agy` as FLUJO and turns `agy`'s usage reporting off.
  - `/v1/messages` and `/v1/responses` refuse such a model for other apps the same way `/v1/chat/completions` does.
  - The `ANTIGRAVITY_CLI_HOME` setting is gone.

### Speed

- Optional: answer faster with remote MCP servers. In one flow turn FLUJO asked each MCP server for its tool list several times and for its resource lists once per model call: five requests for a plain answer and eleven for a turn with one tool call. Turn on Settings > Experimental > Reuse MCP tool lists (or set `FLUJO_MCP_LIST_CACHE=1`) to keep these lists between requests. Only servers that announce changes to their lists are affected; a list is refreshed when the server announces a change, after a reconnect, and at the latest after 60 seconds. With a server that answers in 50 ms, a turn became about 180 ms faster, and a turn with a tool call about 360 ms faster. Off by default.
- Optional: answer faster with a Claude subscription model. Each request started a new Claude Code process, and on a Windows test machine that start took about 1.6 seconds before the model was even asked. Turn on Settings > Experimental > Keep a Claude process ready (or set `FLUJO_CLAUDE_WARM_PROCESS=1`): after a request, FLUJO starts the next process in the background, and the next request with the same model, instructions, tools and account uses it. The answer also no longer waits about 0.7 seconds for the used process to shut down. Each prepared process answers one request only, so nothing carries over between conversations, owners or workspaces. A prepared process waits at most 10 minutes and uses about 250 MB of memory. In this mode Claude Code also leaves out the account's claude.ai connectors, which FLUJO never lets the model use, so every request offers the model only FLUJO's tools. Turns that resume a stored Claude session still start their own process. Off by default.
- Answer flow turns faster. Before every save during a turn, FLUJO registered the save with two lock files on disk so that a backup or restore could wait for it. A turn makes about 26 saves, and on Windows these registrations took most of FLUJO's own time per turn. One registration now covers saves that follow each other closely. Backups and restores still wait for every save, and new saves stop joining as soon as one waits. `FLUJO_WRITER_LEASE_IDLE_MS=0` restores one registration per save.

### MCP servers

- Keep FLUJO's own `flujo` tools working after FLUJO starts on another port. FLUJO saved its address with each built-in server the first time it set one up, so on a new port every chat that used the `flujo` server stopped within seconds with "Failed to list tools for MCP server 'flujo': fetch failed". Built-in servers now get the address FLUJO runs on each time they start, and an old saved address is removed at the next start. An address you entered yourself that is not on this computer is kept.
- Stop starting a new process over and over for a server that prints a line on stdout that is not an MCP message, such as an ordinary log line. FLUJO treated that line as a lost connection, forgot the server without stopping it and started another one every few seconds, so the processes piled up. The server now stays connected and the line goes to its log. When a connection really fails, FLUJO stops the old process before it starts a new one.

### Tool approval

- Show Approve and Reject again when you open a chat that is waiting for a decision. After a reload, a restart or coming back to the chat later, the buttons were gone and the only way out was to stop the run. `GET /v1/chat/conversations/{id}` now includes `pendingToolCalls` while a run waits.

### Starting FLUJO

- Keep starting when a data folder is opened by a different FLUJO installation. A copied built-in server links to the dependencies of the installation that first made it, so a second installation on the same data, such as `npx flujo-ai` beside a global install or a moved folder, stopped with "The copied package dependency link is invalid" and started no tools at all. FLUJO now updates its own link. Your edits to those servers stay, and a link in a package FLUJO did not copy is still left alone.

### Model access

- Connect to MartLLM (formerly UberLLM), a paid service with many models behind one key. Choose MartLLM under Routers & gateways in the manual form. FLUJO fills in `https://api.martllm.com/v1`, suggests model names from MartLLM's list and still recognises old `uberllm.dev` addresses (#1394). See [Connect a model](docs/features/models/connecting.md#martllm).
- Let a workspace switch off the ways to reach a model without a flow, under Settings > Model access. Direct model calls on the `/v1` API and Quick Chat can each be turned off. Quick Chat includes Ask FLUJO, the Flow Generator and existing Quick Chat conversations. Both stay on by default.
- Keep the answer of a Claude subscription model that writes it in the same turn in which it hands off to the Finish node. FLUJO stopped reading as soon as the hand-off was reported, so the answer could come back empty although the model had written one and its output tokens were counted (#1412).
- Fail the run again when a model behind the Antigravity CLI asks for a subagent. Newer CLI releases report that request as a step of type `subagent` instead of `tool`, so FLUJO returned the model's next answer as a normal completion, while it fails the run for every other native tool request. Nothing ran in that case, because the CLI refused the step itself (#1416).

### Harness Lab

- Compare models or flows on the same examples with fixed checks. A comparison run needs no proposing or judging model, takes up to 200 examples, and can check which tools were called. Tools do not run during it. There is an API for it, and no page yet.

### Flow steps

- Add model decisions. A Static node can have a model, often a small and cheap one, answer one typed question about a message: one of several options, yes or no, or a level on a scale. The answer goes into a run variable with probability and reason, stays out of the conversation, and rules or edges act on it. The flow sets what happens when the model gives no usable answer. The question has the shape decision models use, so such models can be added as a provider later.
- Add decision rules. A Static node can hold an ordered list of rules, and the first that applies decides the outcome, sets variables and limits which connected tools later model steps may use. No model takes part, and a condition can demand that a value came from a person, a tool or a rule rather than a model. A human gate can save its answer for this. `/v1/chat/completions` reports the decisions in `flujo_decisions`. If no rule applies, the run stops with an error.
- Make Static nodes follow the same approval as model steps. A real tool call in a Static node now waits when Require Tool Approval is on or when the node's rules cover it, where it used to run at once. Static nodes can also branch on a tool result with no model: an edge condition can test a run variable, read into its JSON, and compare numbers.
- Show and limit which models a flow can reach. `GET /api/flow/{id}/models` lists the models a flow can send data to, including subflows and fallback policy members. A flow can name its `allowedModels`, and any other model stops the run before a request goes out, even if a step's model is changed later. Responses to `/v1/chat/completions` now include `flujo_models`, the models a turn used.
- Let a flow wait for a person. A Static node can stop a run until someone approves or rejects, with no tool involved or right before a real tool call. Such a run appears in the chat and the approval inbox like any tool approval, can be continued from outside, and survives a restart. A rejection stops the run unless the flow says to go on.
- Add a Human step. A flow can stop for a person to approve, fill in a few answers, or check and change a result such as a draft email, then go on with what the person sent. Add it with Add human step in the Easy view or Ask a person on the canvas. The chat shows a card with the question, the content and the deadline; scripts and phones can list and answer waiting steps with `/api/human-tasks`. A yes only counts for exactly what the person saw, the same answer sent twice is safe, and a changed text is kept next to the original. The wait is saved, holds nothing while it waits and survives a restart. It ends after 7 days by default, and a time-out never counts as a yes. Runs that are not saved, such as MCP flow tools, end at once with a clear message instead of waiting.
- Let a step require a person's approval for its tools. A step can name the tools that always need approval, or require it for every tool its server does not mark read-only. This holds even when nobody ticked Require Tool Approval and for automations set to run tools automatically, and read-only tools in the same step run without a click.
- Check a message before any model sees it. Conditions can now sit on edges that leave a Start or a Static node, and they can test the last user message. A flow with such a condition goes back to its Start node on every user turn, so a follow-up question in the same chat is checked like the first one.
- Hold a step's tool list when a tool is called, not only when it is offered. A model could call a tool that an earlier step of the same run had been offered, or one of FLUJO's built-in tools such as `todo` or `read_resource`, even though the current step did not offer it. Such a call now returns an error to the model and does not run.

### Projects

- Give each chat its own project folder. Add any folder as a project from the sidebar, then use the chip above the chat input to see its branch and uncommitted changes, switch or create a branch, or move the chat into a Git worktree of its own ([#1331](https://github.com/mario-andreschak/FLUJO/pull/1331), [#1332](https://github.com/mario-andreschak/FLUJO/pull/1332)).

### Dependencies

- Update `follow-redirects` and `joi` past their high-severity advisories, and bring the other dependencies up to date. Schedules now use `croner` 11: a job set inside a skipped daylight-saving hour runs right after the change, and repeating jobs keep running through a repeated hour.

### System instructions

- Stop adding "[System update] The system context changed…" messages to chats ([#1333](https://github.com/mario-andreschak/FLUJO/issues/1333)). When a step's instructions contained a live value (a `${resource:}` or `${kv:}` pill, or a date), every turn appended a copy of the entire instructions as a user message, which made chats slower and more expensive and showed fake user messages. A chat now keeps the instructions it started with until it is compacted; read live information through tools such as FLUJO MCP's conversation tools, or set the step to `per-turn` to render its instructions fresh every turn.

### Conversation persistence

- Persist live run events to the conversation log again as they happen ([#1319](https://github.com/mario-andreschak/FLUJO/issues/1319)). In production builds the live event tap could not resolve the in-memory conversation state and silently discarded every event, so streamed messages, tool calls and token usage were saved only at the end of a successful turn. Switching conversations hid a running turn, usage was missing, and cancelling a long Agent SDK turn lost all of its work. The same defect hid live state from mid-call cancellation checks and the todo and meeting tools.
- Stop failing finished runs with "Conversation publication refused: publication owner capacity is occupied". Every chat event was saved as its own queued write, and a fixed limit of 64 queued writes refused the rest, so a long agent turn that flushed many messages at once ended as an error after its work had completed. Events that arrive while an earlier one is still waiting are now saved together in one write, and the count limit is gone; queued writes remain bounded by their memory size.
- Let `/api/operations/status` answer on a localhost-only install without an owner login, like the rest of the local API. Network and Public exposure, and installs with an owner policy, still require owner authentication.
- Never lose a chat to a crash or a passing error. Closing the app, an update or an out-of-memory exit during a save used to leave a file behind that refused every later message in that chat with "an unfinished durable publication requires reconciliation", even after restart; a Windows antivirus lock or a brief full disk did the same until restart. Leftover save files are now reclaimed once their process is gone, a half-written line is kept on its own line, a failed append rolls back its own bytes and is retried, and a failure is reported once instead of blocking the conversation.
- Continue long and old conversations after a restart. Their first message no longer fails after a 5-second scan of the history, and the scan no longer freezes other chats while it runs.

### Runtime admission

- Keep chatting on machines with plenty of memory. A fixed 2 GiB process limit stopped every chat, save and input once a long-running server grew past it; the limit now scales with the machine (75% of usable memory, at least 2 GiB).
- Wait briefly instead of refusing when the server is momentarily busy: chat input waits for parsing capacity, a long-running chat no longer occupies one of 16 input slots, opening a conversation waits for a history-read slot, and the chat screen retries a busy or memory-pressured load before showing an error. Opening a large conversation needs far less free memory.

- Bound chat request bodies, JSON work, concurrent parsing and retained input before Flow/provider dispatch. Keep input capacity charged until background producers and terminal error persistence settle; return safe actionable errors and expire bounded IP quotas without resetting active rate windows.
- Bound simultaneous and waiting Flow submissions by process, workspace, conversation and retained input size. Refuse excess work with a retryable pressure error before cancellation registration or execution; preserve active, paused and recovery-owned conversations. Streaming clients receive admission errors before the stream starts, and operations status reports redacted pressure counters.
- Bound subflow item parsing, template expansion and durable plan preparation before child execution. Preserve pending tasks and existing invocation identities when a complete plan exceeds admission limits.
- Admit subflow output joins, framing and captures before materialization; retain completed child histories and pending joins on refusal. Promote each artifact once through four workers, preserve separate presentation on recovery, and reconcile durable fold/resource receipts before retrying effects or advancing the graph.
- Protect unresolved recovery records under cache pressure while allowing persisted, resolved terminal states to leave the cache. Include genuine foreign-realm plain objects and binary backing stores in payload estimates.

### Workspace startup

- Flush runtime lock records before publishing them, report the damaged lock path when owner data is unreadable, and retain the original startup failure for later requests. Preserve the bundled MCP runtime build helper when migrating legacy workspace data.

### Schedule recovery

- Keep saved schedules and pause status visible when a refresh fails, with a clear retry action. Confirm pause and delete changes before updating the display, recover from lost deletion responses, and release stalled requests after 30 seconds. Improve phone controls and localized recovery messages while retaining the calendar/day entry.

### Personas

- Delete an agent that a Persona, an automation or another agent still uses (#1389). Instead of only saying who uses it, "Delete agent" now asks what happens in each place: switch it to another agent, or take the agent away (a Persona without a Core Flow is paused, an automation is turned off, a step is emptied). Everything is switched first and the agent is deleted last, so nothing is left pointing at a missing agent. The MCP `delete_flow` tool takes `replace_with` for the same.
- Delete a Connected App that agents, Personas or automations still use (#1389). Deleting it used to go through at once and left them pointing at an app that was gone, which could stop a Persona's Flows area from loading. "Delete server" now asks what happens in each place: switch it to another app (agent steps and a Persona keep their tool choices), or take the app away (the steps are left without an app, the Persona loses it, the automation is turned off). Everything is switched first and the app is deleted last; if it stops part-way, deleting again asks only about what is left. A Persona that still names a deleted or turned-off app now shows that plainly instead of failing to load.
- Uninstall a package whose agents or Connected Apps are still used outside it (#1389). Uninstall used to delete them without checking. It now removes nothing until you choose, with the same choices, what each outside place uses instead; places inside the package need no choice.
- Keep first-start migration reports accurate after workspace-lock setup, distinguish directory moves from merges, and release the startup lock if snapshot admission fails.
- Check Role-derived Core and Behavior readiness before creation; preserve blocked drafts and provide setup/retry actions. Repair Core editor navigation, add specialist Behaviors after creation, and clarify History outcomes.
- Add an opt-in beginner browser journey with a local model/App fixture, queued-Task restart checks and configuration/privacy assertions. Let users dismiss the first-use telemetry notice without changing privacy preferences, so it no longer traps controls underneath it.
- Bind browser acceptance to a selected release commit, run and build; reject partial or mismatched journey reports and retain checksummed CI evidence for 90 days.
- Localize the default memory-maintenance Behavior heading and keep long History reset-filter labels readable alongside the filters.
- Translate untouched generated Persona Flow names and descriptions in setup and Behavior pickers while preserving custom content. Identify, group, filter and search Persona chats by the Persona, including drafts before their first run and conversations made with an earlier Core Flow.
- Keep keyboard focus on Persona Setup and Apps tabs instead of an App search field below the viewport. Align Portuguese and Chinese Role terminology with the Role library.
- Preserve keyboard focus after Memory corrections and show failed saves inside Memory and Task dialogs. Label Task dependencies and keep pending saves open. Reject corrections of replaced Memories; retain the owner's draft and require review of the current version before continuing.
- Translate concurrent Task-edit conflicts while retaining unsaved input and the original revision. Improve primary, gradient, supporting-text and status-label contrast across the four shared theme presets.
- Show default History filters and inherited Persona language explicitly. Wrap long settings choices and menus, correct section heading levels and singular blocker wording, and translate Role-change help consistently across seven languages.
- Keep failed App-tool and Role-sharing saves visible inside their dialogs, retain drafts and focus the error for keyboard users. Add descriptive, translated loading status messages for Persona surfaces and previews.
- Keep long Persona gallery names and actions within narrow screens, correct gallery/App-tool heading levels, and translate fixed-parameter controls and concurrent App-edit guidance in seven languages.
- Link Persona tabs to named, keyboard-focusable content panels. Reveal focused tabs within the narrow tab strip and keep navigation focus below the sticky header.
- Keep Skip to content focus and browser history aligned, so returning from Persona chat restores the Persona page instead of leaving Chat beneath its URL.
- Show translated chat loading statuses while a Persona conversation opens, without flashing new-conversation guidance or remounting the draft composer.
- Announce observed Task and goal state changes with their names and translated status across Persona areas, without moving focus or repeating unchanged refreshes. Bound simultaneous updates and avoid duplicate generic lifecycle announcements.
- Complete Persona translations in seven languages and improve narrow layouts, contrast, loading messages and dialog focus. Replace browser confirmations, retain failed-save drafts, localize generated History and default Role Behavior labels, correct Role page landmarks, and prevent translated navigation from overlapping workspace controls.
- Add a separate Persona recovery ZIP with integrity validation, private-data disclosure and restoration into a new disabled workspace. Model/App connections require reconnection; saved work does not resume automatically.
- Erase Persona-owned Flow copies/history, specialist-call payloads and private model archives during deletion; prevent stale writers from restoring erased data and protect Role versions referenced by historical work.
- Bound detailed specialist-call retention, improve complete 50k Memory recall, share conversation log counters across server bundles and strengthen runtime/recovery evidence. Run endurance with the production Role factory and verify its saved setup independently; preserve earlier generic-Core results with their limits. Personas remain experimental; see the audit and verification record for measured results and outstanding release gates.

### Subflow collaboration

- Connected subflows automatically offer inline calls, background launches, messages and waits. Remove the global subflow activation switches and the per-node callable-tool toggle; saved session scopes work without an additional gate.
- Let children send progress, questions and results to their parent while working. Keep a finishing parent available for its background children, and identify agent senders in chat and conversation previews.
- Fix detached child IDs, cancellation propagation, concurrent launch admission and late completion races. Keep communication scoped to the current parent/child run and workspace.
- Deliver steering during quiet Claude and Codex SDK turns, preserve pending input on delivery failures, and keep tool-call/result pairs intact. See [Subflow communication](docs/SUBFLOW_COMMUNICATION.md).

### Models

- Discover the context window of vLLM-served models: model listing now reads `max_model_len` when an OpenAI-compatible catalogue has no `context_length`.

## [3.46.1] — 2026-09-28

- Use the browser-facing host and protocol for MCP OAuth callbacks and completion redirects when FLUJO runs behind a Docker or TLS proxy.
- Reserve OAuth sign-in windows during the initiating click, retain detailed authentication errors, and keep failed sign-in details visible on the MCP server card.
- Preserve MCP servers added after a worker's initial snapshot restore when preparing its runtime after restart.
- Add regressions for manually entered client credentials, proxy callback origins, popup failures and worker restart configuration changes.

## [3.46.0] — 2026-09-16

### Security and reliability

- Upgrade Next.js to 16.3.5 and sharp to 0.35.4, and refresh affected transitive dependencies.
- Reject public DNS names that resemble private IPv6 addresses in Network mode.
- Fail model, registry, and secret environment-variable saves when encryption fails; retain previous values and never store an encryption-failure prefix followed by plaintext.
- Add versioned authenticated encryption and stronger new data keys while retaining legacy ciphertext compatibility.
- Preserve tracked edits and local commits during installer reruns; validate the target repository and update only by fast-forward.
- Pin new stable Windows bootstrappers to their release tag and commit; record channel/revision and refuse unsafe in-app updates before stopping the server.
- Honor explicit Windows installer shortcut/start choices, and stop updates when dependency installation, compilation, or artifact validation fails.
- Restore the package wizard's missing build endpoint in clean installations; a broad build-output ignore rule had excluded its route source.

Encryption migration: new writes use authenticated AES-256-GCM and a 32-byte random key. Existing ciphertext remains readable through a versioned keyring; re-entering and saving a secret gives it the new format, while an unchanged masked field may retain its original ciphertext. The public default password provides obfuscation only; configure a private password for storage protection. Historical plaintext failure records also require the explicit repair steps in the migration guide. Make a complete workspace backup before upgrading: older versions cannot read migrated v2 metadata, so downgrade requires restoring that backup. See the [encryption format and migration guide](src/utils/encryption/README.md).

### First-run experience and documentation

- Require and repair model bindings before tutorial execution, and show recovery when a tutorial run fails.
- Make the longer Stage 1 tutorial optional from Onboarding settings; skipping the introduction returns to setup instead of opening another tour.
- Distinguish saved AI configurations from tested connections; preserve corrected credentials on guided setup retries.
- Return manual model creation to its originating page without reopening the connection wizard.
- Show runtime installation guidance for the server's operating system and container mode.
- Add a complete first-conversation guide, missing model/MCP/flow guides, accurate privacy and maturity descriptions, and a generated HTTP route inventory.
- Count completed tests in verification, retire all nine test quarantines with fresh passing evidence, and require verification of the release commit and official repository before publication.

### Workspace and MCP runtime

- Keep the built-in MCP package source canonical while preserving workspace edits and sharing installed dependencies safely.
- Preserve workspace isolation through MCP migration, process startup and portable-worker transfer.
- Preserve cancelled Codex resume sessions without silently starting a fresh conversation.

Known limitation: Personas remain experimental. The full offline 28-day simulation completed all 560 activities and passed recovery, retention and learning checks, but one daily event-append p95 was 169.69 ms against a 150 ms limit. Twelve of thirteen criteria passed; overall endurance acceptance did not. This release does not claim indefinite unattended reliability. See the September 16 remediation record for validation scope and the original audit for the pre-fix findings.

## [3.45.2] — 2026-09-06

- Retry current-process identity lookup during cold Windows PowerShell startup, share concurrent lookup work, and cache successful results.
- Preserve Persona lock ownership/PID-reuse checks; invalid identity results fail closed.
- Report concise startup diagnostics without subprocess output or environment details.

Includes the capabilities and limitations of 3.45.1 below. [Release notes](https://github.com/mario-andreschak/FLUJO/releases/tag/v3.45.2) · [Changes](https://github.com/mario-andreschak/FLUJO/compare/v3.45.1...v3.45.2).

## [3.45.1] — 2026-09-06

- Add experimental persistent Personas, reusable Roles, durable memory, goal follow-up/recovery, and owner pause/continue/stop controls.
- Add portable authenticated cloud-worker execution, supported credential/dependency transfer, and native private discovery.
- Improve MCP credential storage, conversations, model connections, automation/meetings, corporate-network installation, and release argument handling.

Known limitation: this version's clean Windows startup test failed during process-identity initialization; 3.45.2 contains the fix. Personas and MCP Skills remain experimental. Controlled goal acceptance does not establish indefinite unattended reliability. Browser capture/recording exceptions remain tracked. Worker snapshots can contain transferable credentials and must be treated as secrets.

[Release notes](https://github.com/mario-andreschak/FLUJO/releases/tag/v3.45.1) · [Changes](https://github.com/mario-andreschak/FLUJO/compare/v3.45.0...v3.45.1). See [all earlier releases](https://github.com/mario-andreschak/FLUJO/releases) for version-specific history before these summaries.

## Earlier entries retained from the legacy changelog

The following previously unversioned entries predate the current stabilization work; their exact release attribution was not recorded here.

### Fixed
- Bash MCP now explicitly substitutes Windows PowerShell 5.1 only when an explicit `pwsh`
  request cannot find PowerShell 7, reporting the requested shell, effective shell, and reason (#314).
- Bash MCP preflights missing command heads (including pipeline stages) with locale-independent
  diagnostics and adds an exit-code hint for common executable-not-found failures (#314).
- Bash MCP ignores WSL relay launchers when resolving Git Bash and recognizes multi-letter switches
  for Windows file utilities without treating them as external POSIX paths (#314).
- Bash MCP now detects Windows slash switches per command segment, so `cd … && dir /b && rg …` and
  `echo dir /b` no longer report `/b` as a path outside the working roots, while genuine advisories
  (`echo /etc/passwd`, `dir /b && echo /etc/passwd`) are preserved. All seven calls reported in #314
  are pinned by the new `__tests__/mcp/bashIssue314.test.ts` regression suite (#314).
- OpenRouter multimodal chat models (e.g. `outputModalities: ["text","image"]`) were routed to the
  dedicated `/images` / `/videos` media endpoints and failed with a route-not-found error even for
  plain text turns (#370). Routing to the dedicated media route is now reserved for models that are
  media-only (image/video output without text), via a single shared `resolveOpenRouterMediaRoute`
  helper used by both execution and the model-card test.
- Static node `injectOnce` behaved as "once per *conversation*" instead of the documented "once per
  *run*": the injection marker was persisted on the shared run state and never reset, so an
  `injectOnce` node silently injected nothing from the second user turn onward (#381). The marker
  is now keyed by `(logicalRunId, nodeId)`, so a paused/resumed run still dedupes while every new
  user turn injects again; stale markers from earlier runs are pruned.
- Author-time validation no longer reports a hard `static-toolcall-invalid-json` error for static
  tool-call arguments that legitimately contain `${var:…}` / `${res:…}` placeholders in non-string
  positions (e.g. `{"n": ${var:COUNT}}`); such entries now raise the advisory
  `static-toolcall-unverifiable-json` warning instead and are parsed at run time (#381).

### Added
- Agents can now create guarded dashboard tickets for human review, with label pills, related conversation/flow links, a full searchable list with status/label filters, mark-as-done, multi-select and bulk deletion, fully localized in all seven UI languages; "Ask FLUJO" pre-fills the chat composer with a clearly delimited (untrusted) ticket excerpt, and the `/api/tickets` routes are local-only (#379).
- Experimental `experimental.subflowSessions` flag gating resumable Subflow child conversations, with FlowBuilder controls for `per-run` and `per-key` scopes. A Process handoff can now pass a stable `sessionKey`; reusing it appends the task as a follow-up turn to that finished child conversation while retaining its transcript (#363/#391).
- The model card "Test" dialog now shows which adapter/endpoint the flow engine actually resolves
  for a model (`Adapter used by flows`) and exercises that exact adapter, so a green test result now
  matches real chat behaviour.
- OpenRouter media adapter errors are now mapped to an actionable message naming the model and
  endpoint when a dedicated media route genuinely 404s.
- Static node re-entry semantics are now specified in
  [docs/features/flows/static-node.md](docs/features/flows/static-node.md#re-entry-semantics):
  append-on-every-traversal by default, `injectOnce` meaning once per logical run, the
  `(logicalRunId, nodeId)` dedupe key, use cases, edge cases and the validation-rule table (#381).
- New advisory validation rule `static-injectonce-without-loop`: `injectOnce` on a static node
  that is not on a control-flow cycle has no effect and is now flagged as a warning (#381).

## [0.1.3] - 2025-04-07

### Added
- Handoff tools in flowbuilder for improved flow control
- Agent Tools tab in Process Node properties modal
- Message editing functionality in chat interface
- Background execution capabilities for improved performance
- FlujoChatMessage Type for better internal message handling
- Debugging capabilities with step-by-step execution (disabled until ready)
- DebuggerCanvas component for visualizing flow execution (disabled until ready)

### Fixed
- Timestamp validation and handling issues
- Improved error handling in flow execution
- Enhanced logging for better debugging
- Fixed issues with handoff tool generation in ProcessNode

### Changed
- Refactored ProcessNodePropertiesModal for better organization
- Updated UI styling for handoff tools
- Improved API response handling

## [0.1.2] - 2025-03-14

- Flowbuilder UI Rework
- React Re-Rendering Issues
- better stop_reason handling
- better chat experience

## [0.1.1] - Initial Release
