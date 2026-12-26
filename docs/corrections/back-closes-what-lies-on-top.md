# Back closes what lies on top, and only then leaves the page

On a phone Back left the chat although only the menu, Details, a choice or a
question lay over it. Every menu, choice, question and sheet of MUI now has a
step of its own through the theme (`modalDefaults`), so Back does what Escape
does. What FLUJO lays over a page without MUI calls `useOnTop`. Going back from
code uses `stepBack`, which knows these steps; `history.back()` does not. An
address exchanged while a sheet is open also counts for the steps below it, so
Back never opens the sheet again; `onTop` listens from its first line, so that this
address stands there before Next and the page read it.

The panel Details has its steps wherever it lies over a part of the talk, not only
where it covers all of it. An app that has the window to itself is not a sheet,
because it would start anew in one: `useIsAlone` keeps keyboard and screen reader
in it.

Enforced by:
- `__tests__/frontend/components/chatDetails/panel.test.tsx`
- `__tests__/frontend/components/McpAppOwnerHandshake.test.tsx`
- `__tests__/frontend/components/backCloses.test.tsx`
- `__tests__/frontend/components/onTop.test.tsx`
