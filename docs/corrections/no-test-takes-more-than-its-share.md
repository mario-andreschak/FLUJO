# No test takes more than its share of the time of all tests

On a busy machine every test gets several times slower. A test that needs a
second alone still passes; one that needs eight runs into its 15 s limit and
turns a full run red, although nothing is broken. Five files did that in
December 2026, and each passed when it ran alone.

`scripts/verify-test-baseline.cjs` lists the ten slowest files and tests in the
summary of every joined run, with their share of the time of all tests. A share
says more about the test than its seconds do, because a slow machine makes every
test slower. It still moves: the parts of a run are on different machines, and a
busy disk slows only the tests that write a lot. In 39 runs on GitHub the same
file took up to three times its usual share.

`maxTimePercent` in `test-baseline.json` is the largest share one file and one
test may take, with room for that, so one noisy machine does not turn a run red.
It only goes down. Before lowering it, look at the largest shares of many runs,
never of one. It is judged on Linux, where GitHub runs; elsewhere the run only
names the test.

When a test is over it, find the cause: it waits for a time instead of a state,
a mock never answers and the app waits its full patience, it does the same
expensive work again for every case (deriving keys, compiling the sources,
hashing Node, loading modules nobody uses), a stand-in copies everything at
every call although the app does not, it waits for the disk thousands of
times, or the app itself is slow. A longer
limit, a retry or a smaller check is not a fix. A test that writes gigabytes,
or waits for the disk a thousand times, works in `__tests__/helpers/placeForLargeFiles.ts`: in memory where there is
room. Two helpers already share expensive work: `__tests__/helpers/runSources.cjs` compiles FLUJO's sources once
per run for the processes tests start, and `__tests__/helpers/derivedKeys.ts`
derives each key once per test file.

Tests run with the Node arguments of the FLUJO server (`serverNodeArgs` in `scripts/run-local-jest.cjs`). Without them
Node 22 visits every `AsyncLocalStorage` for every promise, and a test that starts FLUJO several times gets slower with
every start.

Enforced by:
- `scripts/run-local-jest.test.mjs` (the Node arguments of the server)
- `scripts/slowest-tests.test.mjs`
- `tooSlow` in `scripts/slowest-tests.cjs`
- `findRaisedTimeLimits` in `scripts/check-lint-ratchet.mjs`
