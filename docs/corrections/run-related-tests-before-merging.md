# Before merging a change without waiting for CI, run `node scripts/test-related.mjs`: your changed tests plus every existing test that imports a file you changed or starts a script that uses it, not only the tests you wrote or touched

On Dec 8, 2026 a session merged #1540 after running only its own test files, as
its brief asked to keep the shared PC light. An existing test that imports the
changed component then failed on main. Jest's full `--findRelatedTests` set is
too wide on a shared machine (a core backend file relates to about 860 of 1,490
suites), so the default is the tests that import a changed file directly;
`--transitive` runs the full set.

On Dec 22, 2026 #1999 changed `scripts/npm-release.mjs` and passed this step, but
two cases of `scripts/release-arguments.test.mjs` then failed on main: that test
starts `scripts/release.mjs` as a program, which imports the changed file, and
only direct imports were followed. The step now reads which scripts a test
starts or preloads, and what those import and start, from the code itself, for
Node's test runner and for Jest. It stops at `src/`, which runs only after a
build. A Node test found this way does not start by itself when CI builds,
downloads or unlocks something for it first, or never runs it; the output names
each one with the reason, read from the workflows. Run those yourself when the
change matters to them.

Enforced by:
- `scripts/test-related.test.mjs`
- `scripts/script-references.test.mjs`
- `scripts/ci-suites.test.mjs`
- `directTests` in `scripts/test-related.mjs`
- `reachedThroughStarts` in `scripts/script-references.mjs`

Verified by:
- `scripts/test-related.mjs` (run it with node before each merge that does not wait for CI)
