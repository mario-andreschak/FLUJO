# A question of an agent holds up its own chat, and nothing else

An agent with memory does one thing at a time. What it asked counted as the thing
it was at, so one open question in one chat stopped all its other chats, its tasks
and its automations until somebody answered. Deleting that chat made it worse: the
question was gone from the screen, and the agent waited for its answer for good.

What waits for a person is at rest. The agent keeps its place in that chat and does
its other work. Only what comes later in the same chat waits for the answer.

The answer is taken whenever the person gives it, also while the agent is busy with
something else or turned off. It is saved and shown at once, and the agent goes on
with it afterwards. Never let the person wait for a free moment of the agent, and
never ask again for what they already allowed.

Enforced by:
- `__tests__/chat/memoryAgentWithAnOpenQuestion.test.ts`
- `__tests__/scheduler/whenItAsks.test.ts`
