# `test-related` runs the Node test suites a change touches, package pins included

The Dependabot bundle (#1604) moved Next to 16.5.0 and turned main red: the
reviewed pin in `scripts/next-lint-glob.test.mjs` still said 16.4.6, and
`node scripts/test-related.mjs` ran only Jest, so nobody ran that pin before
merging. It now also runs Node test-runner suites that changed or import a
changed file, and, whenever `package.json` or `package-lock.json` changed,
every suite an npm script runs that reads them (suites only workflows run need a build first).

A pinned version is moved only after reviewing what changed in the package
for the use the pin guards, never by just changing the number.

Enforced by:
- `scripts/test-related.test.mjs`
- `nodeTests` in `scripts/test-related.mjs`
