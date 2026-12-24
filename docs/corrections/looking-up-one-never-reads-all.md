# Looking up one thing never reads all things of its kind

With 200 apps, each app that connected read the settings of all 200, and each
of 300 automations read the file of all 300 when FLUJO started. That is quick
with ten and takes a minute with hundreds. Ask for the one record
(`loadServerConfigs(name)`), or keep a small index of what callers look for
(`collectionIndex`) and open only the records that match.

Enforced by:
- `__tests__/mcp/oneServerRead.test.ts`
- `__tests__/scheduler/schedulerService.test.ts`
- `__tests__/backend/services/tickets.test.ts`
- `__tests__/enduringAgents/recordsOfOnePersona.test.ts`
