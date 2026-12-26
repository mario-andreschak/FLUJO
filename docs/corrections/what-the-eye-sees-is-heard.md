# Screen readers hear what the eye sees, once and by name

An icon with `aria-label` stays hidden, because MUI hides every icon without
`titleAccess`. A group heading in a menu was read as an entry. A search changed its list
without a sound. An address was read out after every letter.

What changes without the focus moving there is told with `Said`
(`src/frontend/components/ui/Said.tsx`): one short sentence with the name of the thing,
spoken when nothing has changed for a moment. A search tells what it found with `Found`.

Enforced by:
- `flujo/heard-as-seen`
- `__tests__/frontend/components/ui/said.test.tsx`
- `__tests__/frontend/chat/talk/spoken.test.tsx`
