# API Reference

The in-app **/docs** page is a curated reference with request examples. The [generated route inventory](routes.md) lists every explicit App Router handler in this revision; it does not make internal routes stable public APIs.

## REST API

For external chat clients, configure an OpenAI-compatible base URL of `http://localhost:4200/v1` and select a flow model returned by `GET /v1/models`. `GET /v1/models/{id}` returns one listed model. Unknown API addresses and wrong methods return a short JSON error in the OpenAI or Anthropic form, never an HTML page. With no owner policy selected, the default local app accepts arbitrary client API-key values; that compatibility value is **not authentication**. Keep the service on localhost or put deliberate exposure behind authenticating network controls. Worker deployments require their own separate bearer credential.

For an agent that can work longer than a few minutes, send `stream: true` and keep reading its SSE stream. The OpenAI and Anthropic SDKs for Node stop their own request after 300 seconds, while FLUJO sends keepalive events during quiet work. If an AI in the agent fails temporarily, FLUJO keeps trying with growing pauses and the same run goes on, so do not start a duplicate run.

The source includes an opt-in [owner API bearer contract](../security/owner-access-v1.md), selected with `FLUJO_OWNER_AUTH_FILE`. In that profile, native clients send an issued opaque credential in `Authorization: Bearer <token>`: model discovery requires `openai:read`, flow execution requires `openai:execute`, and MCP access requires `mcp:access`, `control:admin` and `secrets:read`. Internal administration defaults to the control/secret requirement; there is no wildcard grant. A missing, expired or revoked credential cannot be replaced by a compatibility API key. Host/exposure, Origin, workspace unlock and worker checks remain separate.

The owner signs in to the browser with such a credential at `/owner/login` ([browser sessions](../security/owner-browser-session-v1.md)) or pairs the first browser once ([pairing](../security/first-owner-pairing-v1.md)). Never place an admin token in browser storage or an EventSource URL.

For several people, an administrator turns on sign-in instead of using an owner file. Each person then makes tokens for their own programs, and a token may do what that person may do: [Several people on one FLUJO](../guides/multi-user.md#automations-and-programs).

Select a workspace explicitly with `x-flujo-workspace` or the supported `workspace` query parameter when addressing workspace-owned resources. Workspace names identify logical data partitions, not users. The installation-wide workspace management endpoint is separate. Locked workspaces must be unlocked through the owner UI before secret-dependent execution.

| Surface | Purpose | Contract |
| --- | --- | --- |
| `/v1/models`, `/v1/chat/completions`, `/v1/responses`, `/v1/messages` | Model discovery and execution: OpenAI Chat Completions and Responses, and the Anthropic Messages API | Curated in-app docs describe supported fields; not every OpenAI feature is implemented. Tools Anthropic or OpenAI define are offered to every model when the calling app runs them; the ones only the provider can run are named in the response header `x-flujo-ignored-tools` ([caller tools](../features/caller-tools.md)) |
| `/api/model`, `/api/flow`, `/api/mcp` | Manage model, agent, and app configuration | Internal administration; use current schemas and do not forward these endpoints publicly |
| `/api/flow/quick-chat`, `/api/projects` | Start a chat from an outside program and choose the folder it works in | The in-app reference has a complete example under Conversations & Execution. `/api/projects` answers only programs on the same computer |
| `/api/workspaces` | GET list with the owner of each; POST create; PATCH rename/roots; DELETE | Installation-wide; names and roots are validated |
| `/api/workspaces/deleted` | GET list; `/{name}` GET one, POST bring back, DELETE for good | Installation-wide; kept for 30 days |
| `/api/tickets` | Query/create tickets and delete by IDs | Workspace-scoped, local/unlocked; child routes manage individual tickets |
| `/v1/personas` and child routes | Create and list agents with memory, goals, and controls | Workspace-scoped; lifecycle and version checks apply |
| `/v1/roles` and child routes | Templates and immutable versions used by agents with memory | Workspace-scoped administration contract |

Read the source handler and its validation schema for internal request bodies before writing an integration. Handle validation errors, forbidden exposure/auth responses, locked-workspace responses, conflicts, and temporary initialization failures. Retry only operations whose side effects you understand.

## MCP API

FLUJO can connect to MCP servers and expose configured servers through `/mcp-proxy/{server}` or flows through `/mcp-flows`. Where people sign in, an MCP client shows the API token of a person (`Authorization: Bearer …`) and works with the rights of that person. Any token reaches the flows and the servers that are open for programs; the tools that make flows or add servers, and FLUJO's own server, need a token for everything its person may do. These transports have their own local/exposure and worker-auth gates. See [Apps](../features/mcp/overview.md), [MCP Apps](../features/mcp/apps.md), and the in-app reference for the selected transport.

## Keeping the reference current

Run `node scripts/generate-api-inventory.mjs` after route changes. CI checks it with `--check`, so added or removed handlers cannot silently disappear from the inventory. Update the curated examples separately when public request/response behavior changes. There is no separately documented stable JavaScript SDK; use the supported HTTP/MCP surfaces.
