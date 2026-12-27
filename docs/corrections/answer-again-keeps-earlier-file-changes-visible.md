# Answer again keeps earlier file changes visible

A new answer does not silently make the earlier answer's file changes disappear. A quiet line says those files are still changed and offers Undo, then Redo after they are taken back.

Enforced by:
- `__tests__/chat/correctedMessage.test.ts`
- `__tests__/frontend/chat/talk/cards.test.tsx`
- `__tests__/flow/buildNodeContext.test.ts`
