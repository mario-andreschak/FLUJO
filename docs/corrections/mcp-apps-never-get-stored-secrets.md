# Stored global variables are never filled into what an MCP App or another program sends, nor into calls to isolated servers

An App may call tools and read resources of its server. FLUJO filled
`${global:NAME}` in those calls too, so an App could write the name of a key and
get its value (#1970). The same App reached this machine's keys through
`/mcp-proxy`, when another FLUJO or program showed it. A new way for an App to
reach a server passes `source: 'app'`, one that passes on calls from outside
passes `source: 'relay'`; reads and prompts go through `valueForServer`.

Enforced by:
- `__tests__/mcp/toolVisibility.test.ts`
- `__tests__/mcp/proxyForward.test.ts`
- `__tests__/mcp/capabilitiesFunctions.test.ts`
- `__tests__/mcp/capabilitiesService.test.ts`
- `__tests__/mcp/isolatedMcpTransport.test.ts`
- `fillsGlobalVariables` in `src/backend/services/mcp/appsProtocol.ts`
- `valueForServer` in `src/backend/services/mcp/valueForServer.ts`
