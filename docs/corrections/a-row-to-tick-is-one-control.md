# A row to tick is one control

Lists where several can be chosen drew a real, hidden checkbox into a row that
was a checkbox itself. Screen readers and the keyboard then met two of them.
Give `ItemRow` only `checked`: it draws the box in place of the picture.

Enforced by:
- `src/frontend/components/ui/ItemRow.tsx`
- `__tests__/frontend/components/uiParts.test.tsx`
