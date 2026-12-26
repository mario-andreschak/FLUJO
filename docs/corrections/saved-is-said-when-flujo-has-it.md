# "Saved" is said only when FLUJO has it

Colours and language said "Saved" while FLUJO was off, and the next start had
the old ones. What a person changes is kept by `useSavedValue` or a
`ChangesStore`: it shows at once, says "Not saved yet" at the field until the
server has it, and is sent again by itself, also after the page was left.

Enforced by:
- `__tests__/frontend/components/AppearanceIsSaved.test.tsx`
- `__tests__/frontend/models/keysOfAis.test.tsx`
