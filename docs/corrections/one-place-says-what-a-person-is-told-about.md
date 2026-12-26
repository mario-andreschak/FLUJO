# One place says what a person is told about

The page, the number in the title and the phones must not each have their own idea of "Needs you". All of them ask
`newsOf` and `waitsForPerson`. What has no chat, such as an agent that was deleted although an automation needs it, comes
to all of them from the same list too, here as on a linked machine.

Enforced by:
- `newsOf` in `src/shared/chat/chatNews.ts`
- `__tests__/frontend/notifications/chatNews.test.ts`
- `__tests__/phones/phones.test.ts`
