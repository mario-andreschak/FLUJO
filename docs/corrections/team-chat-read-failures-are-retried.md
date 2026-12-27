# A failed chat read never discards a team's waiting message

A chat that is missing and a chat that could not be read are different. Team
delivery removes a message only when the chat is proven missing. A storage or
decryption read failure leaves the message in the team outbox for the next
sweep.

Enforced by:
- `__tests__/ultrateam/chatDelivery.test.ts`
- `deliverNow` in `src/backend/services/ultrateam/chatDelivery.ts`
