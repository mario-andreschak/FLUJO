# Every test of a script runs on GitHub

44 test files in `scripts` were in no job. Four of them had failed for
weeks and nobody saw it: one asked for a package version FLUJO no longer uses,
and three drove a check that only ran with files from one October build. 18 more
were only in workflows a person starts by hand.

A new `.test.mjs` file goes into `test:checks` in `package.json`, or into another
job of `verify.yml` or `verify-full.yml` when it needs a build, a browser or
Docker. Code that only such a test still uses is deleted with its test.

Enforced by:
- `scripts/ci-suites.test.mjs`
