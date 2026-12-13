# A tool server FLUJO starts closes again once nobody uses it, and work that uses a server outside a tool call holds it

Started tool servers used to run until FLUJO stopped, so memory crept back up
as workspaces were used (#1776). A sweep now closes each server with no lease,
pin, hold or request for the workspace's idle time, and a closed server starts
again on its next use. Anything that keeps using a server between tool calls
(a model turn, a proxy request, an open MCP App connection) must hold it with
`withServersHeld` or `holdRuntime`; otherwise the sweep can close it under the
work. A tool call already holds a lease through `MCPService.callTool`.

Enforced by:
- `__tests__/mcp/idleToolServerSweep.test.ts`
- `__tests__/mcp/idleCloseHolds.test.ts`
- `__tests__/mcp/runtimeBroker.test.ts`
- `armIdleToolServerSweep` in `src/backend/init.ts`
- `withServersHeld` in `src/backend/services/mcp/mcpLeasePool.ts`
