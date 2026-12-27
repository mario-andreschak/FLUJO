# Looking up one thing never reads all things of its kind

With 200 apps, each app that connected read the settings of all 200, and each
of 300 automations read the file of all 300 when FLUJO started. That is quick
with ten and takes a minute with hundreds. Ask for the one record
(`loadServerConfigs(name)`), or keep a small index of what callers look for
(`collectionIndex`) and open only the records that match.

The same goes for one large thing: whose chat it is stands in its first file, so
nobody opens its 100,000 messages for that (`loadConversationMetadataReadOnly`).
And what is at rest is worked out once, not at every look at the list.

Whoever waits for a start waits only for what is not finished. Automations came
18 seconds late with 10,000 finished works, because each was opened to see that
nothing is left to do.

Enforced by:
- `__tests__/mcp/oneServerRead.test.ts`
- `__tests__/scheduler/schedulerService.test.ts`
- `__tests__/backend/services/ticketList.test.ts`
- `__tests__/flow/chatFiles.test.ts`
- `__tests__/chat/conversationListRoutes.test.ts`
- `__tests__/projects/projectsRoute.test.ts`
- `__tests__/backend/initGating.test.ts`

Verified by:
- `__tests__/enduringAgents/dispatchIndex.test.ts`
- `__tests__/enduringAgents/startLooksAtOpenWork.test.ts`
