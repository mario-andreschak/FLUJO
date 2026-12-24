# A question to an outside agent goes on until there is an answer, a reason or a Stop

The first client took any reply as an answer: a task that was still working, had failed or
came back empty reached the meeting as an empty answer that looked like success. Later a clock
of 30 minutes, and a chat window that gave up, cut off agents that were still at work.
`invokeA2AEndpoint` now follows the task the agent named until it is over. It returns only a
real answer or question, and otherwise says why there is none. When the connection breaks or
the agent cannot be reached it tries again, with longer and longer pauses and without an end;
`followA2ATask` finds the same task again after a restart, so nothing is asked twice. Stop
answers at once and tells the agent to cancel.

Text that already arrived in pieces is not repeated by the final answer, repeated words inside
the pieces stay, and the text of a failure is the reason, never part of an answer.

Enforced by:
- `__tests__/a2a/a2aClient.test.ts`
- `__tests__/a2a/a2aTransport.test.ts`
- `invokeA2AEndpoint` and `followA2ATask` in `src/backend/services/a2a/client.ts`
