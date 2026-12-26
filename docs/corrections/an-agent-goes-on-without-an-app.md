# An agent goes on without an app that cannot be used, and says so

An app can be deleted, switched off, broken, or wait for a key. The agent answers with
the apps it has. The talk names the missing one and the reason once, for the person and
for the AI, until that changes, and the next step has the app when it is back. Never end
a step because of an app, and never leave one out without a word: `processMCPNodes`
answers `missingApps` for it. Only an app that is protected for an execution refuses.

Enforced by:
- `__tests__/chat/worksWithoutAnApp.test.ts`
- `__tests__/mcp/processMcpNodes.test.ts`
- `__tests__/frontend/chat/talk/cards.test.tsx`
