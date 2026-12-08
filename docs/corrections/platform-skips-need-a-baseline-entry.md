# A test that a platform check skips on Linux has its intentionalSkips entry in test-baseline.json before the merge

The full test run checks `test-baseline.json` on Linux only. The shared-folder
tests ran only on Windows (`process.platform === 'win32' ? it : it.skip`), so
they passed on every Windows PC, nobody listed them, and release 3.49.0 stopped
on them after the merge (#1590, fixed by hand in #1589). The lint rule finds
such tests (a conditional `it`/`test`/`describe`, a const holding one,
`skipIf`/`runIf`) and asks for the entry, with the reason and the platforms it
skips on, or for the test to run everywhere.

Enforced by:
- lint rule `flujo/platform-skip-needs-baseline`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
