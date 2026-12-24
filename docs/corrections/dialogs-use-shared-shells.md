# Dialogs use the shared dialog shells

One-off dialogs had different focus, spacing and phone behaviour. Questions,
sheets and existing shared modal shells now own those details. New interface
code must use a shared dialog shell instead of rendering a Material UI dialog
directly.

Enforced by:
- `flujo/dialog-through-shell`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
