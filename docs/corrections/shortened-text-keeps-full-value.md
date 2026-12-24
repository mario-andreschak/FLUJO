# Shortened names always reveal their full text

Names used to be clipped without a reliable way to read the complete value.
Names that may be shortened now use `CutText`, which reveals the full text on
hover, keyboard focus and touch. A one-line or multi-line clamp outside that
component must provide the same full-text access.

Enforced by:
- `flujo/no-cut-text-without-full-text`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
