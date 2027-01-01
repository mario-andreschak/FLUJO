# Use FLUJO from Codex and other Responses API clients

`POST /v1/responses` speaks the OpenAI Responses API, the protocol Codex and ChatGPT Desktop use for custom model providers. Point such a client at FLUJO and it can talk to a flow or to any model you configured.

## Set up Codex

In `~/.codex/config.toml` (Windows: `C:\Users\<you>\.codex\config.toml`):

```toml
model = "model-My Model"
model_provider = "flujo"

[model_providers.flujo]
name = "FLUJO"
base_url = "http://localhost:4200/v1"
wire_api = "responses"
```

`wire_api = "responses"` is required: without it Codex may call a path FLUJO does not serve.

The `model` is an id from `GET /v1/models`:

| Id | What answers |
|---|---|
| `model-<display name>` | The configured model itself, one provider call per request. |
| `policy/<name>` | A fallback policy. |
| `flow-<name>` | The flow, with its own tools and checks. |

Direct models and policies need **Other programs may use your AI models directly** (Settings → Privacy and access), the same as `/v1/chat/completions`.

A page of another website needs your permission first: [Use FLUJO from a web page](../start-here/network.md#use-flujo-from-a-web-page).

## What works

- **Streaming.** With `stream: true` FLUJO sends the Responses event stream: `response.created`, `response.output_item.added`, `response.output_text.delta`, `response.function_call_arguments.delta`, `response.completed` and the related done events. A flow streams as its model writes. A `model-` or `policy/` answer streams its text as the provider writes it when FLUJO can stream from that provider, and otherwise arrives in one piece. A pause of more than 15 seconds is bridged with an SSE comment so the client does not time out.
- **Tool calls for the client.** `function`, `custom` (such as Codex's `apply_patch`) and `namespace` tools are offered to the model, every model included: models that run their own tool loop (Claude and Codex subscriptions, Antigravity) take them too ([caller tools](caller-tools.md)). The model's calls come back as `function_call` and `custom_tool_call` items. The client runs them and sends the results back as `function_call_output` and `custom_tool_call_output` items in `input`, either with the whole conversation or with `previous_response_id` and only the results.
- **Tools OpenAI defines and the client runs**, sent without a schema: `shell` (with `environment: {"type": "local"}`, or without an environment), `local_shell`, `apply_patch`, `computer` and `computer_use_preview`. Every model gets them, not only OpenAI's. Its calls come back as the items OpenAI documents (`shell_call`, `local_shell_call`, `apply_patch_call`, `computer_call`), and the client answers with `shell_call_output`, `local_shell_call_output`, `apply_patch_call_output` and `computer_call_output` (a screenshot as `image_url`). With `stream: true` such a call arrives whole in `response.output_item.done`.
- **Images** in `input_image` parts, including images returned by a tool.
- **PDF files** in `input_file` parts with `file_data`. FLUJO does not keep OpenAI file ids or fetch file urls, so `file_id` and `file_url` are refused by name.
- **Usage** is reported when the provider reports it.
- **Limits.** `max_output_tokens` applies to each AI answer in a flow. An answer that reaches it ends as `incomplete` with reason `max_output_tokens`.
- **Answers as JSON.** With `text.format`, a `model-` or `policy/` id tells its model to answer only with JSON that matches the schema. A schema with `strict: true` also goes to the service itself when FLUJO knows that this AI keeps to schemas and the request offers no tools; if the service refuses it, the words alone apply. The answer is not checked against it.

## What is different

- **Flows run their own tools.** A `flow-` model uses the tools its flow has, and the tools a client offers go along. Only the calls of the client's tools come back to it; the flow's own steps never do.
- **Little server-side history.** FLUJO keeps a response only while it waits for the client's tool results, for up to 30 minutes and also across a restart, as one packed file in the workspace: `previous_response_id` continues it with just those results, and `POST /v1/responses/{id}/cancel` gives it up and stops the run waiting for them. Deleting its chat removes it. Any other `previous_response_id` is refused with `400 previous_response_not_found`: send the whole conversation in `input`.
- **`tool_choice`.** `"auto"` lets the model decide and `"none"` offers no tools. With `"required"` or a named tool, FLUJO tells the model of a `model-` or `policy/` id that it must call a tool, or this one; an agent decides by itself. `allowed_tools` offers only the tools it names. A request that demands a tool FLUJO leaves out (see the next point) is refused with `400 unsupported_tool_type`, and the message names the tool.
- **Hosted tools** that run at OpenAI (`web_search`, `file_search`, `code_interpreter`, `image_generation`, `mcp`, `tool_search`, and `shell` in a container) and types FLUJO does not know are left out, never in silence: the response header `x-flujo-ignored-tools` names them, and a `model-` or `policy/` id also tells its model which tools it does not have, so it can say so instead of making up a result. A flow follows only its own instructions, so its model gets no such note. Codex always sends some of these, so a request that only offers them still gets its answer.
- **How much the AI thinks.** With a `model-` id, `reasoning.effort` sets it for this one answer: FLUJO takes the nearest level this AI is known to have. When FLUJO does not know that the AI has levels, or the AI refuses the level, the AI answers with what is set at it in FLUJO and the header `x-flujo-ignored-settings` names `reasoning.effort`. A refused level is not sent to this AI again until FLUJO restarts. Agents and `policy/` ids always answer with what is set in FLUJO.
- **Settings without an effect.** What FLUJO does not use, such as `reasoning.summary`, `store`, `include`, `parallel_tool_calls`, `top_p`, `service_tier` and `text.verbosity`, does not stop a request, because Codex sends some of it every time: the response header `x-flujo-ignored-settings` names it, and the Response repeats only the settings that were used. Refused with a sentence that says what to send instead are `conversation`, `prompt` and `background: true`, because without them the answer would be to another request.
- **Reasoning items** in the history are skipped, and no reasoning summary events are sent.

## Fleet models

A model used from another machine with "Use here…" on the page Machines (a Fleet model, see [Machines](fleet.md)) talks to its machine over this endpoint, never Chat Completions. With `metadata.fleetAgent: "true"`, and only through a fleet link that allows `models`, the model runs there as that machine's agent, with that machine's tools and the tools the asking chat offers:

- that machine's tool steps come as `mcp_call` items (`server_label` is empty for FLUJO's own helpers, which belong to no tool server);
- a step that waits for the person's approval comes as an `mcp_approval_request` item, answered with an `mcp_approval_response` item and `previous_response_id`;
- the calls of the asking chat's tools come as `function_call` items, answered with `function_call_output` items and `previous_response_id`;
- every Response carries `conversation.id` and `flujo_fleet_agent` (`conversationId`, `status`, `toolsOff`, `contextUsage`), and `usage` counts what the run used.

Only the machine that asked may continue or cancel such a response.

A request with `metadata.fleetAskId` goes on when its line breaks, and is kept under that number as long as its chat. The same number again begins nothing new: it streams everything the run did for this request and listens on. A number that machine does not know, sent without `input`, is refused with `404 fleet_ask_not_known`. `POST /v1/responses/{number}/cancel` stops the run.

Errors use the OpenAI shape, `{ "error": { "message", "type", "code", "param" } }`. This also applies when sign-in, permission, workspace selection or locked encryption refuses the request.
