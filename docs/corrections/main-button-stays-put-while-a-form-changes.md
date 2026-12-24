# The main button of a window stays where it is while its form folds and grows

In the "Add app" window a part of the form folds itself as soon as the test of
the connection has passed. "Add server" stood after the form, moved with it,
and a press at that moment missed it: nothing happened (December 24, 2026). The
buttons of that window now stick to its lower edge, so they are always in sight
and never move.

Enforced by:
- `BIG_APP` in `scripts/workflow-contract.mjs` (the full check runs `e2e/features-first-use/connect.spec.mjs`: the button is in sight from the start, and at the same place after the test)
- `scripts/workflow-contract.test.mjs`
