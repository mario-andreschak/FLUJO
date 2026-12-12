# A result schema passed to `client.request` checks what FLUJO's MCP client hands over, not what the server sent: the negotiating client checks `resultType` itself and removes it, and a server that answers a ping keeps its connection when a request fails

The skills client checked `resultType: "complete"` on results the negotiating
client had already stripped, so every `skills/list` failed. Each failure forced
a reconnect, and the run start that lists skills restarted FLUJO's own `flujo`
server. Tool calls a running Claude subscription or Codex session had planned
against the old connection were then refused as stale for the rest of its turn.
Use the `*ReceivedSchema` schemas from `src/shared/types/mcp/skills.ts` for
requests, and let `withLiveConnection` in `src/backend/services/mcp/liveConnection.ts`
decide when a failure needs a new connection.

Enforced by:
- `__tests__/mcp/skillsListKeepsConnection.test.ts`
