# Use FLUJO from Claude Code and other Anthropic Messages API clients

`POST /v1/messages` speaks the Anthropic Messages API, the protocol Claude Code and the Anthropic SDKs use. Point such a client at FLUJO and it can talk to a flow or to any model you configured, whatever provider that model uses.

## Set up Claude Code

Set these before starting `claude`:

| Variable | Value |
|---|---|
| `ANTHROPIC_BASE_URL` | `http://localhost:4200` (no `/v1`: Claude Code adds `/v1/messages` itself) |
| `ANTHROPIC_API_KEY` | Any value when sign-in and owner sign-in are both off. When either is on, leave `ANTHROPIC_API_KEY` unset and set `ANTHROPIC_AUTH_TOKEN` to your `flo_v1_…` token instead. |
| `ANTHROPIC_MODEL` | An id from `GET /v1/models`, such as `model-My Model` |
| `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL` | The same id, or another one, so the model menu and background tasks stay on FLUJO |
| `CLAUDE_CODE_MAX_CONTEXT_TOKENS` | The **How much it keeps in mind (tokens)** (Context window) value shown for the model in FLUJO, such as `200000`, so Claude Code knows how much history fits |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | `1` (optional, keeps Claude Code from calling Anthropic for anything else) |

PowerShell example:

```powershell
$env:ANTHROPIC_BASE_URL = 'http://localhost:4200'
$env:ANTHROPIC_API_KEY = 'flujo'
$env:ANTHROPIC_MODEL = 'model-My Model'
$env:ANTHROPIC_DEFAULT_HAIKU_MODEL = 'model-My Model'
$env:CLAUDE_CODE_MAX_CONTEXT_TOKENS = '200000'
claude
```

The `model` is an id from `GET /v1/models`:

| Id | What answers |
|---|---|
| `model-<display name>` | The configured model itself, one provider call per request. |
| `policy/<name>` | A fallback policy. |
| `flow-<name>` | The flow, with its own tools and checks. |

Direct models and policies need **Other programs may use your AI models directly** (Settings → Privacy and access), the same as `/v1/chat/completions` and `/v1/responses`.

A page of another website needs your permission first: [Use FLUJO from a web page](../start-here/network.md#use-flujo-from-a-web-page).

## What works

- **Streaming.** With `stream: true` FLUJO sends the Messages event stream: `message_start`, `content_block_start`, `content_block_delta` (`text_delta` and `input_json_delta`), `content_block_stop`, `message_delta` and `message_stop`. A pause of more than 15 seconds is bridged with a `ping` event so the client does not time out. A failure after the stream has started arrives as an `error` event.
- **Tool calls for the client.** Tools with an `input_schema` (and `type` left out or `custom`) are offered to the model, whatever the id names: a model of any provider (the Claude and Codex subscriptions and Antigravity included), a fallback policy or a flow. The model's calls come back as `tool_use` blocks with `stop_reason: "tool_use"`. The client runs them and sends the results back as `tool_result` blocks, including `is_error` results and images. How FLUJO keeps a turn open while the client runs a call is in [caller-tools.md](caller-tools.md).
- **Tools Anthropic defines and the client runs**, sent with a versioned `type` and no schema: `bash_…`, `text_editor_…`, `memory_…`, `computer_…`, `computer_toolset_…` and `browser_toolset_…`. Every model gets them with the inputs Anthropic documents, not only Claude, and a later date in the `type` works too. Calls come back under the name the client expects; for the two toolsets each tool is offered by itself (`configs` switches single tools on and off) and its calls carry `toolset_name`; a tool of a newer toolset that FLUJO does not know is left out and named, as described below, unless `configs` switches it off). The tabs and downloads a client reports in a `browser_state` block reach the model as text.
- **Images and documents.** `image` blocks (base64 or url), PDF `document` blocks (base64 or url) and plain-text documents.
- **System prompt** as a string or an array of text blocks for a `model-` or `policy/` id, where system notes inside the conversation (`role: "system"` messages, as Claude Code sends them) are also kept where they appear; a `flow-` id uses its own step instructions instead.
- **Limits and sampling.** `max_tokens` and `temperature` are passed to the model. `max_tokens` applies to each AI answer in a flow. An answer that reaches it ends with `stop_reason: "max_tokens"`.
- **Stop sequences.** The answer the client gets ends before the first of the `stop_sequences`, with `stop_reason: "stop_sequence"`, whatever provider the model has.
- **Answers as JSON.** With `output_config.format`, a `model-` or `policy/` id tells its model to answer only with JSON that matches the schema. The schema also goes to the service itself when FLUJO knows that this AI keeps to schemas and the request offers no tools; if the service refuses it, the words alone apply. The answer is not checked against it.
- **Usage** is reported when the provider reports it, with cached tokens in `cache_read_input_tokens` and `cache_creation_input_tokens`.
- **Token counting.** `POST /v1/messages/count_tokens` takes the same body and returns an estimate as `{ "input_tokens": n }`.

## What is different

- **Flows run their own tools themselves.** A `flow-` model offers the client's tools on every step, next to the tools its flow has. Only calls of the client's tools reach the client; the flow's own tool calls stay inside FLUJO.
- **Every request stands alone.** Send the whole conversation in `messages`, as Anthropic clients already do. FLUJO keeps no message threads: a request with `thread: {"type": "create"}` is answered like any other, and one that continues a thread gets `404 thread_not_found`, on which the Anthropic SDKs send the whole conversation by themselves (`toolRunner`, `client.beta.messages.thread()`).
- **`tool_choice`.** `{"type": "auto"}` lets the model decide and `{"type": "none"}` offers no tools. With `any` or `tool`, FLUJO tells the model of a `model-` or `policy/` id that it must call a tool, or this one; an agent decides by itself. A request that demands a tool FLUJO leaves out (see the next point) or that it does not offer is refused with `invalid_request_error`.
- **Tools Anthropic runs** on its own servers (`web_search_…`, `web_fetch_…`, `code_execution_…`, `advisor_…`, `tool_search_tool_…`, `mcp_toolset`), the `wait_…` tool of Anthropic's async tools, and types FLUJO does not know are left out, never in silence: the response header `x-flujo-ignored-tools` names them, and a `model-` or `policy/` id also tells its model which tools it does not have, so it can say so instead of making up a result. A flow follows only its own instructions, so its model gets no such note. A flow or a model with a web search of its own in FLUJO can still search.
- **Content blocks.** A `tool_reference` block, with which a client says that a tool can be used from now on, reaches the model as a sentence that names the tool. Blocks of a kind FLUJO does not know, and the calls and results of tools that ran at Anthropic (`server_tool_use`, `web_search_tool_result`, …), are left out of the messages and the request still works: the response header `x-flujo-ignored-blocks` names their kinds.
- **How much the AI thinks.** With a `model-` id, `output_config.effort` sets it for this one answer: FLUJO takes the nearest level this AI is known to have. When FLUJO does not know that the AI has levels, or the AI refuses the level, the AI answers with what is set at it in FLUJO and the header `x-flujo-ignored-settings` names `output_config.effort`. A refused level is not sent to this AI again until FLUJO restarts. Agents and `policy/` ids always answer with what is set in FLUJO.
- **Settings without an effect.** What FLUJO does not use, such as `thinking`, `top_p`, `top_k`, `cache_control`, `context_management`, `metadata` and `service_tier`, does not stop a request, because Claude Code sends some of it every time: the response header `x-flujo-ignored-settings` names it. Claude Code may warn that it does not recognise the model name; the warning is harmless.
- **Thinking blocks** in the history are skipped and no thinking blocks are sent back.
- An image or video model cannot use tools: a request that offers tools to one is refused with `invalid_request_error` and a message that says to use a chat model. A flow step with such a model is offered no tools, and its answer says so when the step had some.

Errors use the Anthropic shape, `{ "type": "error", "error": { "type", "message" } }`, with `invalid_request_error`, `authentication_error`, `permission_error`, `not_found_error`, `request_too_large`, `rate_limit_error`, `overloaded_error` or `api_error`. This also applies when sign-in, permission, workspace selection or locked encryption refuses the request.
