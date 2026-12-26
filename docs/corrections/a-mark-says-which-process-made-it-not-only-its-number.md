# A mark says which process made it, not only its number

In a container FLUJO has the same process number after every start. A lock or lease that holds only the number then looks
like somebody at work, and FLUJO waited for itself: after one hard stop it never opened again, a chat with Claude stayed
locked, and old Codex programs stayed on the disk. The same happens when a computer gives a number out again after a
restart.

Enforced by:
- `flujo/process-alive-through-helper`
- `__tests__/backend/marksOfEndedProcesses.test.ts`
- `isRuntimeProcessIdentityAlive` in `src/backend/services/enduringAgents/runtimeLock.ts`

Verified by:
- `scripts/smoke-container-image.mjs`: the container is ended hard at different moments of its start and during an answer
