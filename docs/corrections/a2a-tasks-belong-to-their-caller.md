# A task or conversation another program starts over A2A is found only by that caller

The first A2A server looked tasks up by the id alone, and ids and contexts are chosen by the
caller, so one caller could read, continue or cancel the work of another. A task is now saved
under a name made of the caller and the task id, and so is the conversation. The caller is the
linked machine, else the signed-in person, else the bearer token, else the person at this
computer.

A finished task keeps its first end: a cancel that arrives late never changes it. Older
finished tasks are packed instead of deleted, so the same id never starts its work twice. A
task that was running when FLUJO restarted is reported as failed instead of working forever.
Starting a task and reading one that nobody works on any more happen under the same lock, so a
caller that
asks at that moment cannot take a new task for a lost one.

Enforced by:
- `__tests__/a2a/a2aTaskStore.test.ts`
- `__tests__/a2a/a2aRoutes.test.ts`
- `callerIdForA2ARequest` in `src/backend/services/a2a/access.ts`
- `startA2ATask` and `saveA2ATask` in `src/backend/services/a2a/taskStore.ts`
