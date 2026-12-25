# Automations act for the person who set them up

A schedule, webhook or other trigger runs with the rights of the person who last
created or changed it, never with those of the workspace owner or of whoever's
request happened to start it. Otherwise a team member could let an automation do
what they may not do themselves.

The scheduler records that person in `create` and `update` itself; routes and
tools never pass one. Everything a trigger does goes through
`runForAutomationStarter`: polling, the AI check, the run, an event sent into a
running chat and the work of a Persona it hands over to. Work that goes on later
(a goal, a helper, a team, a meeting) keeps its person through `continueWorkOf`. An automation without a
recorded person goes on as before, and the page asks for somebody to take it
over.

A start can wait in line, also through a restart. The person is read from the
automation when its turn comes; "Run now" writes down who pressed it.

Enforced by:
- `withAutomationStarter` in `src/backend/services/accounts/automationStarter.ts`
- `runForAutomationStarter` in `src/backend/services/accounts/context.ts`
- `continueWorkOf` in `src/backend/services/accounts/context.ts`
- `__tests__/accounts/backgroundPause.test.ts`
- `__tests__/accounts/workGoesOnForItsPerson.test.ts`
- `__tests__/accounts/hostAccess.test.ts`
- `__tests__/scheduler/mcpEventSteering.test.ts`
