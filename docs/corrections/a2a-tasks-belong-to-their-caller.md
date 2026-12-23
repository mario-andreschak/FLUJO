# A task or conversation another program starts over A2A is found only by that caller

The first A2A server looked tasks up by the id alone, and ids and contexts are
chosen by the caller, so one caller could read, continue or cancel the work of
another. The stored id is now made from the caller and the task id
(`callerTaskId`), and so is the conversation. The caller is the linked machine,
else the signed-in person, else the bearer token, else the person at this computer.

Two more ways to lose a task's truth go with it: a cancel that arrives late never
changes a finished task, and a task that was running when FLUJO restarted is
reported as failed instead of working forever. Cancellation remains visibly live
until its terminal state is saved, so a simultaneous poll cannot mistake that
short interval for a restart. Claiming a turn and healing an orphaned running task
happen under the same task lock. A continued context sends only the new user turn
and resumes the saved conversation, so concurrent tasks cannot erase one another.
The answer is selected only after that turn's own user message. A retry may omit the
context again: its task and user message ids still identify the saved result.
Approval requests fail the A2A turn instead of leaving work parked to execute later.

Enforced by:
- `__tests__/a2a/a2aTaskStore.test.ts`
- `__tests__/a2a/a2aRoutes.test.ts`
- `callerIdForA2ARequest` in `src/backend/services/a2a/access.ts`
- `callerTaskId` in `src/backend/services/a2a/taskStore.ts`
