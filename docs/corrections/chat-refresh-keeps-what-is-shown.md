# A chat that is on screen stays there while it is read again

A finished run, a failed read or a background refresh must not swap the messages
for a spinner or an error, lock the message box, drop messages that were already
loaded or push away what the person is reading. The spinner is only for a chat of
which nothing is loaded yet. Put new data in with `mergeRefreshedChat`; the reply
of a run holds what the model was given, not the chat, so read the chat instead.

Enforced by:
- `__tests__/chat/refreshedChat.test.ts`
- `__tests__/frontend/components/ChatMissedRunEnd.test.tsx`
- `__tests__/frontend/components/ChatMessageActions.test.tsx`
- `mergeRefreshedChat` in `src/frontend/components/Chat/refreshedChat.ts`
