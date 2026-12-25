# Old model turns show their stored messages as chat bubbles, each decoded from the archive exactly once

The view of an old request used to print the archived JSON text as it was
stored. Tool results from Claude are JSON inside JSON, so every quote and
backslash showed up escaped several times over (#1498). Read stored messages
with `modelTurnChatMessages`, which parses each one once; never stringify a stored message again for display.

Enforced by:
- `__tests__/frontend/modelTurnChatMessages.test.ts`
- `__tests__/frontend/components/chatDetails/parts.test.tsx`
- `modelTurnChatMessages` in `src/frontend/components/Chat/modelTurnChatMessages.ts`
