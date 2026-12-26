# After an action the focus is where the person goes on

What was pressed or typed in often leaves the page with the action, and the focus falls
out of the page with it. Put it on what was made, on the next line, or back on the button
that comes in the place of a field: `useFocusNext` does it as soon as the place is there.
Lists do it with `useFocusRow`.

Enforced by:
- `__tests__/frontend/agents/agentsPage.test.tsx`
- `__tests__/frontend/models/aiModelsPage.test.tsx`
- `__tests__/frontend/chat/chatHead.test.tsx`
- `__tests__/frontend/chat/talk/talkKeys.test.tsx`

Verified by:
- `e2e/features/keyboard.spec.ts`
