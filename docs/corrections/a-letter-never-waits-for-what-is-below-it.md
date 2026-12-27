# A letter never waits for the list or the text below it

Typing stopped for a third of a second in the search of the agents, because
each letter drew the whole list again before it was shown. An answer of five
million letters stopped its page for half a minute, because all of it was cut
into paragraphs and drawn at once.

A search field is `SearchField`: it shows the letter and lets the list follow.
Texts are drawn with `RichText`, which cuts and draws only what is near the
window. Copying, printing and "Find in this chat" still have the whole text.

Enforced by:
- `__tests__/frontend/components/ui/searchField.test.tsx`
- `__tests__/frontend/components/ui/textSections.test.ts`
- `__tests__/frontend/automations/mapGraph.test.ts`
