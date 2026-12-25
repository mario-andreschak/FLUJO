# A list the shared file server gives a chat is asked for in that chat's name, so it never shows another project's files

One `filesystem` server serves every chat, and tool calls carried the chat's
folders (#1492) while resource lists did not: the "@" list and the AI of one
project saw file names from another (#1970). Pass the chat to
`mcpService.listServerResources` wherever a list is shown to a person or an AI.
Asking for a list never binds a new chat to a project. The list only decides what
is offered: finding out which server answers a read asks without the chat, so a
file someone picked for a step is still read. When the chat's folder cannot be
looked up, the list is longer rather than empty.

Enforced by:
- `__tests__/mcp/stdioServers.test.ts`
- `__tests__/flow/mcpResourceTools.test.ts`
- `__tests__/projects/foldersForToolCall.test.ts`
- `__tests__/api/referenceSearchAppsRoute.test.ts`
- `__tests__/frontend/components/chatBox/namesAndCommands.test.tsx`
