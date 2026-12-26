# An app an AI reaches through a tool of FLUJO belongs to the chat of that AI, so what it asks stands there

FLUJO's own tool server is a program of its own. A call it makes back to FLUJO
names only the run (`_meta.flujo.ownerScope`). A tool of FLUJO that calls a tool
of an app finds the open call of that run with `toolCallInFlightOf` and calls the
app inside `withToolCallOfRun`: the question stands in the chat, Stop ends both
calls, and the time a person takes counts for neither. Its request to FLUJO has
no time limit of its own.

An agent that has to ask for the browser first runs in a saved chat
(`asksForBrowser`), also when an automation or another agent starts it.

Enforced by:
- `__tests__/mcp/callMcpToolInChat.test.ts`
- `__tests__/mcp/agentPermissions.test.ts`
- `__tests__/mcp/flujoHttpClient.test.ts`
