# Tools of the app that calls FLUJO

An app that talks to FLUJO through `POST /v1/responses`, `POST /v1/messages` or
`POST /v1/chat/completions` can offer its own tools, as Codex, Claude Code and the
OpenAI and Anthropic SDKs do. Every model FLUJO serves can use them (#1975):

| What the app names | What happens to the app's tools |
|---|---|
| `model-<name>` of a provider that answers one request at a time (OpenAI, Azure, Anthropic API, Gemini, OpenRouter, Requesty, xAI, Mistral, Ollama, LM Studio, LiteLLM) | They go to the provider as they are. The model's calls come back to the app. |
| `model-<name>` of a model that runs its own tool loop (Claude subscription, Codex subscription, Antigravity) | They are added to that model's tools. When the model calls one, FLUJO keeps the model's turn open, hands the call to the app and goes on with the app's result in the same turn. |
| `policy/<name>` (a fallback policy) | Like the member that answers. Once a call has gone to the app, the turn stays with that member. |
| `flow-<name>` on `/v1/messages` | Every Process step offers them next to the flow's own tools. The flow runs its own tools itself; only calls of the app's tools go to the app. The run waits for the app's result and goes on. |
| `flow-<name>` on `/v1/responses` and `/v1/chat/completions` | The same as on `/v1/messages` when the request offers tools (#1954). On `/v1/responses` the app may send its results with `previous_response_id` only. |
| A Fleet model ("Use here") | They travel to the machine the model runs on, over that machine's `/v1/responses`, next to the tools it has there (#1954). A call of one comes back here, and the result goes back to the same run on that machine. A machine on a FLUJO older than 3.51.2 cannot take them: the answer says to update that machine. |
| An image or video model | It cannot use tools. A request that offers tools gets `400` with code `tools_need_a_chat_model`. In a flow, a step with such a model is offered no tools at all, and when the step had tools, its answer says it ran without them. |

## What the app sees

- The model's calls arrive in the protocol the app speaks: `function_call` and
  `custom_tool_call` items on `/v1/responses`, `tool_use` blocks on `/v1/messages`
  and `tool_calls` on `/v1/chat/completions`, streamed and not. The answer stops
  there (`stop_reason: "tool_use"`, `finish_reason: "tool_calls"`).
- A call that waits in FLUJO has an id like `call_flujo_<32 hex digits>`. The app
  sends its result with that id in its next request, with the whole conversation as
  usual. FLUJO matches the id and the same turn or run goes on.
- Pictures in a result, and text or pictures the app sends in the same message as
  its results (Claude Code adds notes there), go to the waiting model with the
  results.
- The app's tools run in the app, under the app's own approvals. FLUJO's approval
  setting covers FLUJO's own tools only.
- When a flow step already has a tool with the same name as one of the app's tools,
  or the name belongs to FLUJO (`handoff`, `handoff_to_…` and FLUJO's other own
  tools), the model sees the app's tool as `app_<name>`. The app always gets its own
  name back.

## Tools whose shape Anthropic or OpenAI define

Both providers define tools that an app offers by `type` only, without a name or a
schema of its own. FLUJO treats them by who runs them (#1980):

| Who runs it | Tools | What FLUJO does |
|---|---|---|
| The app | Messages: `bash`, text editor, `memory`, `computer`, the computer and browser toolsets. Responses: `shell` on the app's computer, `local_shell`, `apply_patch`, `computer`, `computer_use_preview` | Offers them to every model with the documented inputs. The app gets the calls in the documented shape and sends its results as usual. |
| The provider | Web search, web fetch, code execution, file search, image generation, hosted tool servers, tool search, `shell` in a container | Leaves them out, because nobody but that provider can run them. The header `x-flujo-ignored-tools` names them to the app, and one line in the instructions names them to a model the app asks directly (a flow follows only its own instructions). A request that demands one with `tool_choice` gets an error that names it. |

A type FLUJO does not know is treated like the second row, so an app that adds a new
provider tool keeps working. The same goes for a single tool of a newer computer or
browser toolset: FLUJO offers the ones it knows and names the others in the header,
unless the app switched them off. The tables are `src/shared/anthropicMessages/providerTools.ts`
and `src/shared/openaiResponses/providerTools.ts`.

## How long a turn waits

A turn or run that waits for the app heals itself; nothing stays blocked until a
restart:

- It waits 30 minutes for the app. (A person who is asked something has no limit.)
- At most one waiting turn per GiB of memory is kept (at least two); when more wait,
  the one that waited longest is let go.
- A flow run that waits for its app is the first run stopped when another run of the
  same workspace needs a run slot and none is free. A waiting run of another
  workspace is stopped only when every run slot of FLUJO is taken.
- When the app stops the run, someone presses Stop in FLUJO's chat, or FLUJO
  restarts, the wait ends. An app that hangs up before its answer is there, streamed
  or not, stops the run too: an SDK that asks again after its time is over does not
  leave the first run working next to the second.
- When FLUJO is busy and turns the app's result away ("try again"), the result is
  not used yet: the app's retry still goes on with the same turn.

A turn that was let go is not lost: when the app's result comes later, FLUJO answers
it from the conversation the app sends, as a new turn. The app does not need to do
anything different.

The coding agents keep their own limits on how long one tool call may take. The
Claude subscription waits without a limit. FLUJO tells Codex to wait up to seven days.
Antigravity's limit is its own; if it stops waiting first, the app's late result is
answered from the conversation, as above.

## Checking it

"Test it" on an AI runs a tool call. For the Claude subscription, Codex and
Antigravity it runs one twice: once in a chat and once the way an app that calls
FLUJO does. The details say which one failed.

Tests: `__tests__/model/clientToolsEveryAdapter.test.ts` (every adapter),
`__tests__/flow/callerToolsInRuns.test.ts` (flows),
`__tests__/messages/clientToolsSubscription.test.ts` and
`__tests__/responses/clientToolsSubscription.test.ts` (the endpoints),
`__tests__/messages/requestToChat.test.ts` and `__tests__/responses/requestToChat.test.ts`
(the tools Anthropic and OpenAI define),
`__tests__/model/testToolConnection.test.ts` (the card). The check with real models
is `scripts/client-tools-real.mjs`.
