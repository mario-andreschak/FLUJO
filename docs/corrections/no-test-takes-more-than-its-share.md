# No test takes more than its share of the time of all tests

On a busy machine every test gets several times slower. A test that needs a
second alone still passes; one that needs eight runs into its 15 s limit and
turns a full run red, although nothing is broken. Five files did that in
December 2026, and each passed when it ran alone.

`scripts/verify-test-baseline.cjs` lists the ten slowest files and tests in the
summary of every joined run, with their share of the time of all tests. The
share is the same on a quick and on a slow machine, so it says something about
the test and not about the machine. `maxTimePercent` in `test-baseline.json` is
the largest share one file and one test may take. It only goes down. It is judged
on Linux, where GitHub runs; elsewhere the run only names the test.

When a test is over it, find the cause: it waits for a time instead of a state,
a mock never answers and the app waits its full patience, it does the same
expensive work again for every case (deriving keys, compiling the sources,
hashing Node, loading modules nobody uses), or the app itself is slow. A longer
limit, a retry or a smaller check is not a fix. Two helpers already share
expensive work: `__tests__/helpers/runSources.cjs` compiles FLUJO's sources once
per run for the processes tests start, and `__tests__/helpers/derivedKeys.ts`
derives each key once per test file.

Enforced by:
- `scripts/slowest-tests.test.mjs`
- `judgeSlowest` in `scripts/slowest-tests.cjs`
- `findRaisedTimeLimits` in `scripts/check-lint-ratchet.mjs`
