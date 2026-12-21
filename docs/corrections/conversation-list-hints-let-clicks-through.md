# The hints in the conversation list let clicks through

Conversation rows in the Talk sidebar are stacked closely. A hovered row's
`Tooltip` opens directly over the row below it; with MUI's default interactive
popper it stays open as the pointer moves onto the next row and catches the
click, so switching between adjacent conversations stalls until the pointer
leaves the hint. Give every `Tooltip` in `ChatHistory.tsx` `disableInteractive`.

Enforced by:
- `__tests__/frontend/components/ChatHistory.test.tsx`
- `scripts/tool-approval-journey/run.mjs`
