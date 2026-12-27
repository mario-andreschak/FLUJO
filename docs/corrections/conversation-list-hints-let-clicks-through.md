# The hint in the list of chats lets clicks through

The rows of the chats are stacked closely. A hint that opens over the row below,
or stays open as the pointer moves onto it, catches the click there, so changing
between two chats stalls until the pointer leaves the hint. The list has one
hint for all rows (`CutTextHint`). It stands beside the row and is
`disableInteractive`.

Enforced by:
- `__tests__/frontend/components/chatList/list.test.tsx`
- `disableInteractive` in `src/frontend/components/ui/CutTextHint.tsx`
