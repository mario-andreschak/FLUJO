# Before merging a change without waiting for CI, run `node scripts/test-related.mjs`: your changed tests plus every existing test that imports a file you changed, not only the tests you wrote or touched

On Dec 8, 2026 a session merged #1540 after running only its own test files, as
its brief asked to keep the shared PC light. An existing test that imports the
changed component then failed on main. Jest's full `--findRelatedTests` set is
too wide on a shared machine (a core backend file relates to about 860 of 1,490
suites), so the default is the tests that import a changed file directly;
`--transitive` runs the full set.

Enforced by:
- `scripts/test-related.test.mjs`
- `directTests` in `scripts/test-related.mjs`

Verified by:
- `scripts/test-related.mjs` (run it with node before each merge that does not wait for CI)
