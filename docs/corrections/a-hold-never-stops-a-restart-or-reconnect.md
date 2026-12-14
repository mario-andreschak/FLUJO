# A request's own hold on a tool server never stops that server from being reconnected or restarted: only leases and real pins do

A `/mcp-proxy` request, a model turn and an open App hold their server so the
idle sweep leaves it open. The same request may then need the server
reconnected, or the bundled FLUJO server restarted before its five-minute
access ends. Counting the hold as "in use" made the request wait on itself:
first as "Server 'flujo' is in use" (#1815), then as the server running past
its access and answering "Owner approval required" (#1822). Code that decides
whether a reconnect or restart would interrupt someone asks
`hasWorkToInterrupt`; `hasDemand` is only for the idle sweep.

Enforced by:
- `__tests__/mcp/bundledWorkloadRestart.test.ts`
- `__tests__/mcp/waitUntilUnused.test.ts`
