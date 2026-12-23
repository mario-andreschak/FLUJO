# Stored global variables are never filled into what an MCP App sends, nor into calls to isolated servers

An App may call tools and read resources of its server. FLUJO filled
`${global:NAME}` in those calls too, so an App could write the name of a key and
get its value (#1970). A new way for an App to reach a server passes
`source: 'app'`; reads and prompts go through `valueForServer`.

Enforced by:
- `__tests__/mcp/toolVisibility.test.ts`
- `__tests__/mcp/capabilitiesFunctions.test.ts`
- `__tests__/mcp/capabilitiesService.test.ts`
- `__tests__/mcp/isolatedMcpTransport.test.ts`
- `valueForServer` in `src/backend/services/mcp/valueForServer.ts`
