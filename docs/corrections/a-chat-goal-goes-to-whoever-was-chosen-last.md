# The next turn of a chat goal goes to whoever was chosen last, also to an agent with memory

A goal stopped without a word once an agent with memory answered in its chat,
and gave the agent before one more turn when somebody else had just been
chosen: the goal looked at the chat first and then waited for its turn while it
held the chat, so the choice had to wait too. The goal waits without the chat
now and looks again before it begins. A turn that waits in the inbox of a busy
agent with memory is taken back when the goal rests or somebody else is chosen.
When nobody is left to answer, the goal rests and says so. Its turns are done
for whoever set the goal and are no part of the run that ended before.

Enforced by:
- `__tests__/chat/chatGoalAnswerers.test.ts`
- `__tests__/frontend/components/chatDetails/parts.test.tsx` (the goal stays on the page)
