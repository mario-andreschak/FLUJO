# An eval case fails only because of the model, never because of the case or the runner

The first full #1701 baseline (Dec 11, 2026) showed cases that failed for every model,
Haiku included, for reasons that had nothing to do with the models:

- F9-03 and F9-04 wanted "4182" and "98311"; every model wrote "4,182" and "98,311".
  Harness answers now count a number the same with or without digit groups.
- F5-05 asked for the last entry of a stored result, which the stored result's preview
  already shows, so no model needed to read it. It now asks about an entry in the middle.
- F10-01 errored for every model that handed off to the researcher: a comparison moves only
  the flow it runs to the model under test, and the researcher sub-flow stayed on the
  runner's placeholder. Each model now gets its own researcher, and nothing answers the
  placeholder, so the dry run and CI fail when a step is left on it.

The perfect stand-in model hid all three: it writes exactly the required text, plays the
expected tools, and answered on the placeholder too. When a case fails for every model in a
round, read the answers before counting it.

Enforced by:
- `__tests__/harness/engine.test.ts`
- `__tests__/harness/evalCaseSet.test.ts`
- `scripts/harness-eval/validate-summary.test.mjs`
