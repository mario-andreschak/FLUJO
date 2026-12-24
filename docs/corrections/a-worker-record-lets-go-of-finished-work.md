# A worker's record lets go of finished work, and interrupted work waits for a person

FLUJO kept every tool call a worker ever made in one file of at most 20,000
entries. A full file refused all work for good, and a run that was stopped or
lost blocked its task with no way out. Keep only what a check still needs, one
small file per task, and give a held task a way out where the person sees it.
A file nobody can read holds only its own task, never the page or the other goals.

Enforced by:
- `__tests__/executionExtensions/originalOwnerRecord.test.ts`
- `__tests__/executionExtensions/originalOwnerAuthority.test.ts`
- `closeSteps` in `src/backend/services/originalOwner/record.ts`

Verified by:
- `__tests__/enduringAgents/goalRuntime.test.ts`
