# The interface has no blur or slow decorative motion

Blurred glass and long decorative transitions made pages harder to read and
made navigation feel delayed. Interface code now uses solid surfaces, and pages
appear at once.

The rule finds blur in `filter` and `backdropFilter`, times over 200 ms in
`transition` and `animation` styles, and `timeout` over 200 on `Fade`, `Grow`,
`Slide`, `Zoom` and `Collapse`. A page that fades in with a shorter time is
still wrong: remove the wrapper.

Enforced by:
- `flujo/no-blur-or-slow-motion`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
