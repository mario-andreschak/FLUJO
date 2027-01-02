# Flujo Features

This section provides detailed documentation for Flujo's features.

- **[Agents with memory](./agents-with-memory.md)**: All of them on one page: who needs you, who is at work on what, what comes next and what got done, with answers, tasks and goals right on the card.

- **[Views of your apps](./views-of-apps.md)**: Boards, charts, files, a terminal or a live browser beside the chat, in a window or on your Dashboard.

- **[Ultrateam](./ultrateam.md)**: Type `/ultrateam` and a job in a chat: a lead, builders and one reviewer do it together on a FACTORY board, with messages, checklists and a team card. Work counts only once the reviewer accepts it.

- **[Bring in your chats](./bring-in-your-chats.md)**: Go on in FLUJO with chats from Claude Code, Codex, ChatGPT and Claude: from this computer or from an export file.

- **[Second opinions](./second-opinions.md)**: One press asks another AI about the chat you are in. It can also be an agent, an AI on another machine or an outside agent; the answers come back into the chat.

- **[Outside agents](./a2a.md)**: Connect agents of other programs and use them like every AI you have, and let other programs ask FLUJO's agents (A2A protocol).

- **[Improve agents](./improve-agents.md)**: Better instructions for an agent, tested on examples from your chats, with an honest word on what the test proves and a way back.

- **[Chat commands and dynamic tool parameters](./dynamic-references.md)**: Current context, entity pickers, tool/resource references, and hidden parameter presets

- **[Agents that talk to each other and share to-do lists](./agent-families.md)**: Children of one agent, helpers included, message each other by name or the whole family at once, with receipts. A parent can hand a child a to-do list and see "researcher: 2 of 4 done" in its own checklist; items left open come back with the result.
- **[Ultracode: workflows that run many helper agents](./ultracode.md)**: Type "ultracode" or use `/ultracode on`, and the AI writes a short script that starts helper agents, runs them side by side and collects their answers; a live card shows each helper, stopped runs continue from their run log, and a workflow can be saved as a chat command or an agent.

- **[Tool result size limit](./tool-result-size-limit.md)**: Tool results go to the model whole by default; a setting can move larger ones to a run resource (automatic or 32 KB to 1 MB), with a safety net that keeps runs going.

- **[Codex and the Responses API](./responses-api.md)**: Use a flow or a configured model from Codex, ChatGPT Desktop and other Responses API clients through `POST /v1/responses`, with streaming and tool calls.

- **[Claude Code and the Anthropic Messages API](./messages-api.md)**: Use a flow or a configured model from Claude Code and other Anthropic Messages API clients through `POST /v1/messages`, with streaming and tool calls.

## Reach a model without a flow

Direct model calls on the `/v1` API and chats with an AI let a person talk to a model without a saved agent, so an agent's checks do not apply to them. A workspace can switch off either one under **Settings → Privacy and access → What agents and apps may do**. Both are on by default.

| Switch | When it is off |
|---|---|
| Other programs may use your AI models directly | `/v1/chat/completions`, `/v1/responses` and `/v1/messages` answer `model-<name>` and `policy/<name>` with status 403 (`direct_model_calls_disabled`), and `/v1/models` lists flows only. |
| Chats may use an AI without an agent | New and existing chats with an AI stop with status 403 (`quick_chat_disabled`), and the chat asks for an agent. Asking FLUJO and letting FLUJO write an agent stop too. |

These switches keep people on flows. They do not stop someone who can open the Settings page or edit flows, because that person can change the switch or build a flow. To rule that out, do not give them access to the FLUJO interface.

An Antigravity model without an API key is never reachable from other apps, whatever these switches say: it runs on the Google sign-in of the computer running FLUJO, and Google's terms do not allow that. `/v1/models` does not list it, and a `model-<name>`, `policy/<name>` or `flow-<name>` request from another app that reaches it answers status 403 (`antigravity_sign_in_not_for_outside_apps`). See [Staying within Google's terms](models/antigravity-runtime.md#staying-within-googles-terms).

Saved flows, automations and FLUJO's own internal model use, such as the bug report helper, are not affected.

## A chat with an AI

Choose an AI and write what you need. Such a chat (`quick-chat` in the code and
the API) automatically exposes
`discover_capabilities`, `list_mcp_servers`, `list_mcp_server_tools`,
`call_mcp_tool`, `list_flows`, `explain_flow`, `read_flow`, and `execute_flow`.
The model finds relevant connected apps or saved agents, inspects their schemas
or definitions, and invokes them as needed. It keeps a checklist for multi-step
work ("1 of 3 done") and writes an [Ultracode workflow](./ultracode.md) when the
person asks for one. Nobody has to choose apps or single tools first; "Setup of
this chat" offers both, and instructions of one's own.

The backend resolves the bundled FLUJO connection by package identity, including
renamed connections. A missing or disabled FLUJO connection produces a recovery
message. Starting a chat does not load every app's tools or every saved agent up front.
Each chat keeps the setup it started with even if defaults change later. Execution continues through the existing MCP
and flow runtime and the chat's tool-approval setting.

Who answers stands below the text of the message box and can be changed there,
also in the middle of a chat. "Setup of this chat" has the settings that AI has:
how hard it thinks, speed, creativity and the longest answer. A change applies
from the next message, is saved with the chat and never touches the saved AI
model or another chat. Settings a newly chosen AI does not have are dropped. For
a fallback group the levels all its members share are offered. Helpers the chat
starts use the AI's saved settings. A branch of such a chat copies its setup.

Ask FLUJO and the World guide share this discovery bootstrap and retain their
direct page-action tool. World conversations targeting a saved flow or Persona
use that target's authored configuration. Model-to-agent conversion still uses
explicit app/tool selections and creates a saved flow.

## Workspaces

- **[Workspaces](./workspaces.md)**: Independent sets of flows, models, conversations and MCP servers inside one installation — on-disk layout, migration from a pre-workspace install, the optional `workspace` API parameter, and the navbar tabs (Issue #406)

## Model Context Protocol (MCP)

- **[Overview](./mcp/overview.md)**: Introduction to the Model Context Protocol
- **[Local Servers](./mcp/local-servers.md)**: Running local MCP servers
- **[GitHub Servers](./mcp/github-servers.md)**: Using GitHub MCP servers
- **[Launch-and-connect servers](./mcp/launch-and-connect.md)**: Programs FLUJO starts here and talks to over HTTP: their own free port, waiting until they answer, restart and stop (Issue #392)

## Flows

- **[Flow Node Types](./flows/README.md)**: Reference guides for individual FlowBuilder nodes
- **[Static node](./flows/static-node.md)**: Inject authored messages and synthetic tool exchanges into a conversation
- **[Running Flows](./flows/running-flows.md)**: How to run and monitor flows
- **[FlowSpec ↔ FlowBuilder UI Coverage](../engineering/design/flowspec-ui-coverage.md)**: Which DSL capabilities the visual FlowBuilder can author vs. what still requires the generator / `POST /api/flow/compile` (Issue #186)
- **[Flow Templates](./flows/templates.md)**: Using and creating flow templates
- **[Agents saved by older versions](./agents-of-older-versions.md)**: what stays as it was and how FLUJO reads it
- **[Resumable Subflow Sessions](./subflow-session-scope.md)**: `per-run` and caller-addressable `per-key` scopes that let a Subflow resume a child conversation across repeat visits inside one parent run (Issue #363/#391)

### Process Node vs Subflow Node: input/output modes

Both Process nodes and Subflow nodes have an **input mode** (what the step *receives*)
and an **output mode** (what *later* steps or the chat see of the step's work). The
value names look similar but mean different things per node type, which is a common
source of confusion (see Issue #152).

> **Important:** input modes only reshape the *wire view* a model/subflow sees. The
> persisted conversation transcript always stays lossless.

#### Terminology map

Informal words people use map to specific, differently-named settings:

| Word you might use   | Where it actually lives                | Internal value(s)                          |
|----------------------|----------------------------------------|--------------------------------------------|
| "last-message"       | **inputMode** (both node types)        | `latest-message`                           |
| "full-conversation"  | Process Node **outputMode** only       | `full-conversation` (vs `latest-message`)  |
| "isolated"           | **inputMode** (both node types)        | `isolated`                                 |
| (full history in)    | **inputMode** default (both)           | `full-history`                             |
| (subflow output)     | Subflow Node **outputMode**            | `steps` \| `final-only`                    |

`latest-message` means the most recent exchange: the last user message plus the last
settled assistant response after it. Process nodes also retain their current in-flight
tool tail so an agentic loop can continue safely.

#### Input mode comparison (what the step receives)

| inputMode        | Process Node                                                                 | Subflow Node                                                                                       |
|------------------|------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------|
| `full-history`   | The whole assembled context, unchanged.                                      | The whole parent transcript, **sanitized** (see below).                                             |
| `latest-message` | System prompt(s) + the most recent exchange, **including the current turn's in-flight tool calls/results**. | The most recent exchange from the **sanitized** transcript.                                         |
| `isolated`       | System prompt(s) + `isolatedPrompt` as a single synthetic user message; prior conversation dropped. | The parent conversation is ignored; the child receives `promptTemplate`/`prompt` as its only user message. |

**Key difference — Subflow sanitizing:** in *every* history mode, a Subflow node first
runs the parent transcript through a sanitizer that **always drops** system messages,
tool-result messages, and **any assistant turn that made tool calls** (handoff or
otherwise). Only user messages and prose-only assistant messages survive. A Process node
does **not** do this — it keeps the current turn's tool exchange.

#### Output mode comparison (what comes out)

| Node type    | outputMode values                | Meaning                                                                                          |
|--------------|----------------------------------|--------------------------------------------------------------------------------------------------|
| Process Node | `full-conversation` (default) / `latest-message` | `latest-message` hides this step's tool calls/results from *later* steps (they see only its final response). Persistence stays lossless. |
| Subflow Node | `steps` (default) / `final-only` | Controls how the child's events fold into the parent **live view**. The child's final answer is **always** injected back into the parent transcript regardless of this setting. |

#### How messages pass between conversations: injection vs tool-call parameters

- **Injection (default):** a Process node injects the scoped message array into the
  model request; a Subflow node passes `{ messages }` (history modes) or `{ prompt }`
  (isolated) to the child, and the child's final answer is injected back into the
  parent transcript as an assistant message attributed to the node.
- **Tool-call parameters:** every Subflow handoff tool accepts a `task` for that child
  job. A routing model may call the same handoff repeatedly in one response; every call
  is queued. For an isolated Subflow, the configured prompt is the default when `task`
  is omitted and `task` overrides it when supplied. Process-to-Process handoffs keep
  their existing caller-prompt behavior.

#### Session scope

The **session scope** of a Subflow node decides whether repeat visits within one parent
run go on in the same child conversation — useful for retry loops (e.g. produce →
validate → re-produce) where re-stating the whole task on every retry is wasteful. New
nodes use `per-key`: an incoming Process handoff can choose a stable `sessionKey` and
later send follow-ups to that specific finished child chat. `per-run` keeps one
conversation for the node, and `per-visit` starts a new one every time. See
[Resumable Subflow Sessions](./subflow-session-scope.md) for the full picture, including
current limitations.

#### Subflow execution queue

One visit of a Subflow node is always represented as a job queue: an ordinary traversal
creates one job, while repeated model handoff calls create multiple jobs for that same
child. The step itself can ask for several jobs too, in the editor under
**What it works on**: a fixed list of jobs (`spawnBriefs`), one job for each entry
of a list (`mapOverList`), or the same job for several agents (`parallelSubflowIds`).

**How many may work at once** (`concurrencyLimit`) controls active workers, not accepted work. **One
after the other** is the value `1` and runs jobs sequentially; a higher value runs up to that many in parallel. Additional
jobs wait in the queue, available worker slots are kept full, and all results are folded
in request order after the queue drains.

Afterward, graph topology controls the handoff. A terminal Subflow returns to the
Process node that actually invoked it. A Subflow with an explicit outgoing edge follows
that successor instead.

#### Worked example (Issue #152)

> "I set a Subflow node to `last-message` (`latest-message`) and it received the whole
> conversation, but the tool calls/results were stripped."

This is expected behavior, not a bug:

1. The tool calls/results were removed by the Subflow **sanitizer**, which runs in every
   history mode independently of the input mode.
2. With a single user turn, the most recent exchange can look like the entire sanitized
   conversation even though intermediate assistant turns are dropped.

## Models

- **[Connecting Models](./models/connecting.md)**: How to connect to AI models
- **[Model Settings](./models/settings.md)**: Configuring model settings
