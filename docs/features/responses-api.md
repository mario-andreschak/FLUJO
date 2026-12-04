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
- **Tool calls for the client.** `function`, `custom` (such as Codex's `apply_patch`) and `namespace` tools are offered to the model. The model's calls come back as `function_call` and `custom_tool_call` items. The client runs them and sends the results back as `function_call_output` and `custom_tool_call_output` items in `input`.
- **Images** in `input_image` parts, including images returned by a tool.
- **Usage** is reported when the provider reports it.
- **Limits.** `max_output_tokens` ends a long answer as `incomplete` with reason `max_output_tokens`.

## What is different

- **Flows run their own tools.** A `flow-` model uses the tools its flow has. The tools a client offers are ignored and none of the flow's internal tool calls reach the client, so a coding agent that needs its own file and shell tools should use a `model-` or `policy/` id.
- **No server-side history.** Every request is answered on its own. `previous_response_id` is refused with `400 previous_response_id_not_supported`: send the whole conversation in `input`. Responses are not stored.
- **`tool_choice`.** `"none"` offers no tools. Other values are ignored and the model decides.
- **Hosted tools** such as `web_search`, `file_search`, `local_shell` and `image_generation` are left out. A tool type FLUJO does not know is refused with `400 unsupported_tool_type`.
- **Reasoning items** in the history are skipped, and no reasoning summary events are sent.
- A provider that cannot take tools (the Claude and Codex subscription adapters) refuses a request that offers them with `400 tools_not_supported_for_this_model`.

Errors use the OpenAI shape, `{ "error": { "message", "type", "code", "param" } }`.
