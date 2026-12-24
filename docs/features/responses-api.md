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

Direct models and policies need **Allow direct model calls** (Settings > Model access), the same as `/v1/chat/completions`.

## What works

- **Streaming.** With `stream: true` FLUJO sends the Responses event stream: `response.created`, `response.output_item.added`, `response.output_text.delta`, `response.function_call_arguments.delta`, `response.completed` and the related done events. A flow streams as its model writes. A `model-` or `policy/` answer streams its text as the provider writes it when FLUJO can stream from that provider, and otherwise arrives in one piece. A pause of more than 15 seconds is bridged with an SSE comment so the client does not time out.
- **Tool calls for the client.** `function`, `custom` (such as Codex's `apply_patch`) and `namespace` tools are offered to the model, every model included: models that run their own tool loop (Claude and Codex subscriptions, Antigravity) take them too ([caller tools](caller-tools.md)). The model's calls come back as `function_call` and `custom_tool_call` items. The client runs them and sends the results back as `function_call_output` and `custom_tool_call_output` items in `input`, either with the whole conversation or with `previous_response_id` and only the results.
- **Images** in `input_image` parts, including images returned by a tool.
- **Usage** is reported when the provider reports it.
- **Limits.** `max_output_tokens` ends a long answer as `incomplete` with reason `max_output_tokens`.

## What is different

- **Flows run their own tools.** A `flow-` model uses the tools its flow has, and the tools a client offers go along. Only the calls of the client's tools come back to it; the flow's own steps never do.
- **Little server-side history.** FLUJO stores only responses that are waiting for the client's tool results. Each one is compressed in its own workspace file, is loaded only when `previous_response_id` names it, and stays available after a restart. Continuing, cancelling, expiry, or deleting its chat removes it. Any other `previous_response_id` is refused with `400 previous_response_not_found`: send the whole conversation in `input`.
- **`tool_choice`.** `"none"` offers no tools. Other values are ignored and the model decides.
- **Hosted tools** such as `web_search`, `file_search`, `local_shell` and `image_generation` are left out. A tool type FLUJO does not know is refused with `400 unsupported_tool_type`.
- **Reasoning items** in the history are skipped, and no reasoning summary events are sent.

## Fleet models

A model used from another machine with "Use here" on the Fleet page (a Fleet model, see [Fleet](fleet.md)) talks to its machine over this endpoint, never Chat Completions. With `metadata.fleetAgent: "true"`, and only through a fleet link that allows `models`, the model runs there as that machine's agent, with that machine's tools and the tools the asking chat offers:

- that machine's tool steps come as `mcp_call` items (`server_label` is empty for FLUJO's own helpers, which belong to no tool server);
- a step that waits for the person's approval comes as an `mcp_approval_request` item, answered with an `mcp_approval_response` item and `previous_response_id`;
- the calls of the asking chat's tools come as `function_call` items, answered with `function_call_output` items and `previous_response_id`;
- every Response carries `conversation.id` and `flujo_fleet_agent` (`conversationId`, `status`, `toolsOff`, `contextUsage`), and `usage` counts what the run used.

Only the machine that asked may continue or cancel such a response.

Errors use the OpenAI shape, `{ "error": { "message", "type", "code", "param" } }`.
