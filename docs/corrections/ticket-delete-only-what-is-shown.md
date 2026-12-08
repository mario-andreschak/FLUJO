# The All tickets dialog deletes only selected tickets it shows, and only the newest search fills the list

"Delete selected" deleted every selected ticket, including ones the current
search or filter hid, and an older search answer arriving last replaced the
newer list (#1554). The dialog drops hidden tickets from the selection when the
list loads, deletes only selected tickets that are shown, and ignores answers
to every request but the newest.

Enforced by:
- `__tests__/frontend/components/AllTicketsDialog.test.tsx`
- `AllTicketsDialog` in `src/frontend/components/Tickets/AllTicketsDialog.tsx`
