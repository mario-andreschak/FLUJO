# Text only screen readers hear is hidden with visuallyHidden from @mui/utils

In MUI `sx`, a number up to 1 is a fraction of the parent, so `width: 1` means
100%. A hand-made "hidden" box with `width: 1, height: 1` and `clip` was as wide
as the Fleet machine panel: the panel scrolled sideways and cut off its own
labels as soon as anything in it scrolled into view (#1888). `sx={visuallyHidden}`
gets every detail right.

Enforced by:
- `flujo/visually-hidden-from-mui`
- `tooling/eslint-plugin-flujo/rules.test.mjs`

Verified by:
- `scripts/fleet-ui-screens.mjs` (screenshots of every Fleet page state)
