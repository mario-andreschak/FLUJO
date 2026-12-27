# A message costs what is sent, not what the chat holds

In a chat of 100,000 messages it took seconds until the AI had a new one, although
only the summary and the last few messages go out. Everything on the way went
through the whole chat: it was copied, counted, compared and searched for one call,
in some thirty places, and after every tool again.

A step takes its part of the chat first (`context/stepPart.ts`) and works only with
that. Who has to know something about the whole chat at every step keeps what it
found and looks only at the new messages (`grownChat.ts`): finished messages never
change, so comparing the objects tells what is still the same. Going back reads the
log from its end (`loggedBackwards`). A copy goes on from the summary there is. What really has to read a whole chat once, such
as its first summary, does it in short turns.

The test counts how many messages are read and how much is prepared, in a short and
in a long chat. Time says nothing on a busy computer.

Enforced by:
- `__tests__/chat/longChatSends.test.ts`
- `__tests__/chat/copiedChatKeepsSummary.test.ts`
- `__tests__/flow/grownChat.test.ts`
- `__tests__/model/stepPart.test.ts`
- `__tests__/flow/conversationLog.test.ts`
