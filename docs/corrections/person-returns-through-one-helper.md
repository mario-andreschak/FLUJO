# What is read again when the person comes back to the window goes through `useOnReturn` or `onReturn`, not through listeners of its own

Eight parts of the pages had their own listeners for `focus` and
`visibilitychange`. The browser sends both when somebody comes back, so some
parts read everything twice, and those with only one of the two missed a window
that was shown again without a click.

The rule finds `focus` listeners. A `visibilitychange` listener is right for what
stops while the window is hidden, such as an animation.

Enforced by:
- `flujo/person-returns-through-helper`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `__tests__/frontend/hooks/useOnReturn.test.ts`
