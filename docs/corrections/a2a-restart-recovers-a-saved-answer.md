# An A2A restart recovers an answer that the chat saved

A server task stores the conversation that performs its work. When a restart
leaves the task marked as working, FLUJO checks that exact turn before calling
it failed. A failed save of the terminal state also leaves that working pointer
recoverable. A completed turn becomes the task's durable answer, so retrying
the request cannot start the paid work again.

Enforced by:
- `__tests__/a2a/a2aRoutes.test.ts`
- `recoverFinishedTask` in `src/backend/services/a2a/server.ts`
- `runTask` in `src/backend/services/a2a/server.ts`
- `loadSettled` in `src/backend/services/a2a/taskStore.ts`
