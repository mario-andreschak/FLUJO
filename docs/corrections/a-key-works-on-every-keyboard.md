# A key works on every keyboard

Ctrl+F, Ctrl+Z and "Choose all" looked for a Latin letter, so on a Russian or Greek keyboard nothing happened. A key with
a letter is read with `isShortcut` from `src/frontend/utils/keyboard.ts`: the letter counts as it stands on the keyboard,
and where the keyboard has other letters, the key at its place does. Alt never belongs to it, because AltGr writes signs.
A new key also goes into the list of all keys (`src/frontend/components/shared/KeyList.tsx`) and into the tip of its
button (`useKeyNames`).

Enforced by:
- lint rule `flujo/letter-keys-through-helper`
- `__tests__/frontend/components/chatBox/chatPage.test.tsx`
