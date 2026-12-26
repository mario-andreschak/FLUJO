# A chat finds its app under every name it had

A chat keeps a copy of its agent, and that copy knows the apps by name. The names an
app had stay with the app (`formerNames`), so what still knows it by one of them asks
`src/backend/services/mcp/appNames.ts`: never compare a name from a chat, a revision or
a running call with the saved apps yourself. An app that takes over an old name later
is another app.

`appNamesAt` is the time up to which the names in a chat are right. Only what really
looked sets it: `followAppNames`, which every way of loading a chat goes through, and
`renameAppInChats`. A save never moves it. A new place in a chat that names an app
belongs into `appsNamedIn` and `putAppNames`.

Enforced by:
- `__tests__/chat/chatsFollowRenamedApps.test.ts`
- `__tests__/chat/memoryAgentFollowsRenamedApps.test.ts`
