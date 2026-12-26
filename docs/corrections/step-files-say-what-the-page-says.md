# Step files look for the words the page shows now

A step file finds buttons and results by their words, and only a browser runs it,
hours after a pull request changed them. In one day three texts moved on and
their steps did not, and main was red each time. `npm run check:feature-map` now
compares the words of every step with the English texts and the code, on every
pull request. Words that come from the data a step works with, or from several
texts beside each other, are marked with `"isNotOneText": true` in the step.

Enforced by:
- `scripts/check-feature-map.test.mjs`
- `npm run check:feature-map`
