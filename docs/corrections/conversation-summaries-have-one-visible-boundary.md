# Conversation summaries have one visible boundary

When earlier messages become a summary for the AI, the talk keeps every message and adds one quiet line for that boundary. Reusing the same boundary adds no second line. Steps keeps the summary as a step of its own, also when the work is over.

Enforced by:
- `__tests__/model/wireContext.test.ts`
- `__tests__/frontend/components/chatDetails/parts.test.tsx`
- `__tests__/frontend/chat/talk/cards.test.tsx`
- `__tests__/shared/stepLineOf.test.ts`
