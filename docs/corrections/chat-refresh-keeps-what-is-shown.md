# A chat that is on screen stays there while it is read again

A finished run, a failed read or a lost connection must not swap the messages
for a spinner or an error, lock the message box, drop messages that were already
loaded or push away what the person is reading. The waiting sign is only for a
chat of which nothing is loaded yet. What the server says goes into the copy the
page has; it never replaces what the person did and the server has not said yet:
their messages, drafts and marks lie on top until the server has them, also when
sending failed.

Enforced by:
- `__tests__/frontend/components/chatStore/following.test.ts`
- `__tests__/frontend/components/chatStore/pages.test.ts`
- `__tests__/frontend/components/chatStore/messages.test.ts`
- `__tests__/frontend/components/chatStore/ownChanges.test.ts`
