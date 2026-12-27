# A row that scrolls by costs nothing

Scrolling through 10,000 chats and opening 10,000 actions stood nearly at the
50 ms the browser checks allow, and a busy machine sometimes went over it. The
causes were never one slow thing: the hint of a cut name measured each row that
passed under a resting pointer, one changed chat sorted all chats into their
groups again, and one new action made the browser look at the style of the whole
talk. Measure with `workWithoutBreak` 30 times and treat what is nearer to the
limit than half of it. The limit stays.

Enforced by:
- `e2e/features/chat-list.spec.mjs`
- `e2e/features/talk-reading-column.spec.ts`
- `__tests__/frontend/components/ui/cutTextHint.test.tsx`
- `__tests__/frontend/chat/list/listEntries.test.ts`
- `__tests__/frontend/components/chatStore/render.test.tsx`
