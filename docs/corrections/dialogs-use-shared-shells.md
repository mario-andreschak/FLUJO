# Dialogs use the shared dialog shells

One-off dialogs had different focus, spacing and phone behaviour. `Question`
and `Sheet` in `src/frontend/components/ui` own those details. Only these two
files may import the Material UI `Dialog`, `Drawer`, `SwipeableDrawer` or
`Modal`. Older dialogs are listed in `eslint-suppressions.json` until they move.

Enforced by:
- `flujo/dialog-through-shell`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
