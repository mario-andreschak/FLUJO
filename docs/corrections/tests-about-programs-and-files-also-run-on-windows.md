# Tests about programs, files and locks run on Windows as well

Most people use FLUJO on Windows, but nearly every test ran only on Linux. Windows ends programs, holds files open, follows
links and gives process ids again in its own way, so mistakes there were found by people. The nightly full check now runs
these tests on Windows too. When one is red, the nightly issue names the test. It does not hold a release up.

There is no list to keep: `scripts/windows-tests.cjs` takes a test because of its folder, its name or what it imports.
`npm run test:windows` runs them. A file in which every test is skipped on Windows stays out.

- A time limit in such a test only ends a test that hangs. Starting a program takes many times longer on Windows.
- Windows gives a process id again within seconds. "No program with this id runs" and "a new one has another id" are no proof
  there; wait for what FLUJO heard or for what the new program wrote.

Enforced by:
- `scripts/windows-tests.test.mjs`
- `scripts/nightly-full-check/report.test.mjs`
- `.github/workflows/verify-full.yml` (job `windows-programs-and-files`)
