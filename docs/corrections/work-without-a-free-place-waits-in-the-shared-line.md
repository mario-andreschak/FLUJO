# Work that finds no free place waits in the shared line; it never answers "busy", "in use" or "try again later"

Use `waitingLine(name)` from `src/utils/waitingLine.ts` instead of a private
counter with a refusal. Its size follows the machine, only the caller leaving
ends a wait, and `onWait` says how many wait before one.

Enforced by:
- `__tests__/utils/waitingLine.test.ts`
- `__tests__/flow/modelTurnArchiveWriteBudget.test.ts`
- `__tests__/flow/runResourceCopyAllocation.test.ts`
- `__tests__/mcp/clientTasksLifecycle.test.ts`
- `__tests__/mcp/serverTasks.test.ts`
