# Before merging a change without waiting for CI, run `node scripts/test-related.mjs`: your changed tests plus every existing test that imports a file you changed or reaches it through the scripts it loads, starts or reads, not only the tests you wrote or touched

On Dec 8, 2026 a session merged #1540 after running only its own test files, as
its brief asked to keep the shared PC light. An existing test that imports the
changed component then failed on main. Jest's full `--findRelatedTests` set is
too wide on a shared machine (a core backend file relates to about 860 of 1,490
suites), so the default is the tests that import a changed file directly;
`--transitive` runs the full set.

On Dec 22, 2026 #1999 changed `scripts/npm-release.mjs` and passed this step, but
two cases of `scripts/release-arguments.test.mjs` then failed on main: that test
starts `scripts/release.mjs` as a program, which imports the changed file, and
only direct imports were followed. The step now reads from the code itself what a
test loads, starts, preloads or reads by path, however many files are in
between, for Node's test runner and for Jest. A file the branch deleted or
renamed counts too, since a test may still use its old path. The search stops at
`src/`, which runs only after a build. A Node test found this way does not start
by itself when CI builds, downloads or unlocks something for it first, or never
runs it; the output names each one with the reason, read from the workflows. Run
those yourself when the change matters to them.

On Dec 25, 2026 main turned red twice more. #2154 added a file that starts a
program, and the test that goes through all of `src/` and knows every such file
was not run. Every change below `src/` now also runs the Jest tests that list its
folders. #2155 changed `bin/process-tree.mjs`; the test that failed imports a file
in `src/` that imports it. The tests of such files now run too.

What the search cannot see, so CI has to catch it: a Node test that walks the whole
repository or a folder it names without a `/` (`tests/installer-repository.test.mjs`
reads all of `src` and `bin`), a file a tool finds by itself (ESLint its
`eslint.config.mjs`), and a Jest test that lists a folder outside `src/`.

Enforced by:
- `scripts/test-related.test.mjs`
- `scripts/script-references.test.mjs`
- `scripts/ci-suites.test.mjs`
- `directTests` in `scripts/test-related.mjs`
- `sourceFolderTests` in `scripts/test-related.mjs`
- `testsBehindSources` in `scripts/test-related.mjs`
- `reachedFiles` in `scripts/script-references.mjs`

Verified by:
- `scripts/test-related.mjs` (run it with node before each merge that does not wait for CI)
