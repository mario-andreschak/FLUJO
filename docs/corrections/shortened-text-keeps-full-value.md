# Shortened names always reveal their full text

Names used to be clipped without a reliable way to read the complete value.
A name that may be too long for its place uses `CutText`, which shows the full
text on hover, keyboard focus and touch. Only names are shortened: errors,
states, descriptions and the labels of controls wrap.

The rule finds `noWrap`, `textOverflow: 'ellipsis'` and line clamps outside
`CutText`. Whether a text is a name needs judgment.

Enforced by:
- `flujo/no-cut-text-without-full-text`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
