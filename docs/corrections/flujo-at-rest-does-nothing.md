# When nothing changed, FLUJO reads no files and pages ask for nothing

Each page asked on its own timer, and jobs that run every minute read every
finished chat, goal, team and workflow again. With much saved work FLUJO read
three thousand files a second although nobody did anything. A page uses
`useUpToDate` and reads after a change. A regular check looks into an index of
open work, or rests until something it looks after exists. An hourly job uses
`lookWhenSaved`. A start does not open finished work either. How the parts fit
together is in `docs/architecture/quiet-at-rest.md`.

Enforced by:
- `__tests__/backend/services/idleSweeps.test.ts`
- `__tests__/chat/chatStreamChanges.test.ts`
- `__tests__/frontend/components/changes.test.tsx`
- `__tests__/frontend/components/changesBetweenWindows.test.tsx`
- `__tests__/frontend/components/AgentWithMemory/AgentPage.test.tsx`
- `__tests__/frontend/automations/automationsPage.test.tsx`
- `__tests__/flow/modelTurnPacking.test.ts`
- `__tests__/fleet/fleetRegularLook.test.ts`
- `__tests__/fleet/fleetWatching.test.ts`
- `__tests__/harness/worker.test.ts`
- `__tests__/utils/lookWhenSaved.test.ts`
- `__tests__/enduringAgents/personaRuntimeRetentionSweep.test.ts`
- `useUpToDate` in `src/frontend/hooks/useUpToDate.ts`

Verified by:
- `__tests__/enduringAgents/startLooksAtOpenWork.test.ts`
- `npm run journey:at-rest`
