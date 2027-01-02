# A long talk or list is one stop on the way through the page

A chat had up to 186 stops between its title and the message box. Tab goes through the
parts of a page; the arrow keys go through what is in a part. The talk of a chat does it
in `src/frontend/chat/talk/useTalkKeys.ts`; menus and tabs do it with MUI, and buttons that
belong together stand in a `Toolbar` (`components/ui`). A message longer
than the window is scrolled to its edge first, so an arrow never jumps over text nobody saw.

Enforced by:
- `__tests__/frontend/chat/talk/talkKeys.test.tsx`
- `__tests__/frontend/components/chatBox/aroundTheText.test.tsx`

Verified by:
- `e2e/features/keyboard.spec.ts`
