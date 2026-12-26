# Every focus is seen, also in high contrast

High contrast takes backgrounds, shadows and tints away. What is chosen, open or focused
then needs an edge or the colours of the system: `src/app/globals.css` and
`src/frontend/utils/muiTheme.ts` do it for everything with `aria-current`,
`aria-selected`, `aria-pressed` or `aria-checked`. Whoever takes the ring of a field away
(`outline: none`) puts one on what stands around it.

Enforced by:
- `__tests__/frontend/focusIsSeen.test.ts`

Verified by:
- `e2e/features/keyboard.spec.ts`
