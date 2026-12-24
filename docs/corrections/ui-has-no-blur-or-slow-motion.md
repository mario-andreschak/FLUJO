# The interface has no blur or slow decorative motion

Blurred glass and long decorative transitions made pages harder to read and
made navigation feel delayed. Interface code now uses solid surfaces and
instant page changes. Backdrop filters, blur filters and slow animation or
transition values are rejected.

Enforced by:
- `flujo/no-blur-or-slow-motion`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
