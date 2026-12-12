# A run that errored for an outside reason has no verdict

The first Light round for #1701 looked 17 to 19 points worse than Full. On both OpenRouter
routes F5 had 0 passed, 0 failed and 18 errors, and F10 0, 0 and 12: FLUJO had refused every
one of those runs for memory ("Insufficient memory to admit another Flow execution"), in a
dev-mode FLUJO, while the Full round ran a production build. `--compare` counted the refused
runs as failures and printed 0%.

Now an outside error (FLUJO busy or short of memory, connection, provider, rate limit, a silent
provider) has no verdict and is left out of the pass rate; the table prints how many each group
had, and a group with too few verdicts is "not decided". The runner tries such runs again with a
growing pause. Harness Lab comparisons wait for a free run instead of being refused at once.
Summaries record FLUJO's mode, and `--compare` refuses summaries of different modes, case sets
or commits.

Enforced by:
- `scripts/harness-eval/validate-summary.test.mjs`
- `__tests__/harness/comparison.test.ts`
