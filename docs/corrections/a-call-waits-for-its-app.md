# A call to a tool of an app waits for the app, then it is checked

An app can be updated, started again, renamed or given another key while an AI works
with it. The call waits until the app is ready, the chat says so at once, and the call
then runs when the app still has the tool with the same fields. Ask `toolOfNow`
(`src/backend/execution/flow/handlers/toolNamespace.ts`) before a call; never answer
the AI that a tool is gone because its connection is another one now.

Enforced by:
- `__tests__/chat/callsWaitForTheirApp.test.ts`
- `__tests__/chat/chatsFollowRenamedApps.test.ts`
