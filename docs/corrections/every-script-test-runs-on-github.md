# Every test of a script runs on GitHub

44 test files in `scripts` were in no job. Four of them had failed for
weeks and nobody saw it: one asked for a package version FLUJO no longer uses,
and three drove a check that only ran with files from one October build.

A new `.test.mjs` file in `scripts` goes into `test:checks` in `package.json`, or
into another job of a pull request or a full run. Code that only such a test
still uses is deleted with its test.

Enforced by:
- `scripts/ci-suites.test.mjs`
