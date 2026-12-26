# An approval stands for the app and what it may do, never for how FLUJO is reached

Opening FLUJO for the network stopped every app that starts as a program on this
computer, FLUJO's own four too, and no page brought them back. Who may open
FLUJO is a matter of sign-in, and who may start programs one of host access
(`src/backend/services/accounts/hostAccess.ts`). An app that does need an
approval shows the button for it beside the sentence that says so, on its page and in a chat.

Enforced by:
- `__tests__/mcp/localHostCompatibility.test.ts`
- `__tests__/frontend/components/AppsPage/appApproval.test.tsx`
- `__tests__/frontend/chat/talk/cards.test.tsx`
- `__tests__/mcp/processMcpNodes.test.ts`
