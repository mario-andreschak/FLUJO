# A team outbox message leaves only after the chat stored it

Starting a chat turn is not delivery. If the turn rejects before it accepts the
message, or FLUJO stops before a live chat stores a steering message, the team
outbox must still hold it. A later sweep retries the same stable message id.
The team waits only until the chat stored the message, never for the end of the
chat's turn: that can take hours, and one sweep looks after all teams.

Enforced by:
- `__tests__/ultrateam/chatDelivery.test.ts`
- `deliverNow` in `src/backend/services/ultrateam/chatDelivery.ts`
