# A list the shared file server gives a chat is asked for in that chat's name, so it never shows another project's files

One `filesystem` server serves every chat, and tool calls carried the chat's
folders (#1492) while resource lists did not: the "@" list and the AI of one
project saw file names from another (#1970). Pass the chat to
`mcpService.listServerResources` wherever one is known. Asking for a list never
binds a new chat to a project.

Enforced by:
- `__tests__/mcp/stdioServers.test.ts`
- `__tests__/flow/mcpResourceTools.test.ts`
- `__tests__/projects/foldersForToolCall.test.ts`
- `__tests__/frontend/components/ChatInputReferenceSuggestions.test.tsx`
