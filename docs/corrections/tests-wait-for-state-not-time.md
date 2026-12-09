# A test waits for the event or state it needs, never for a fixed time

A sleep such as `await new Promise(r => setTimeout(r, 20))` guesses how long
the code under test takes. On a loaded CI machine the guess is wrong and the
test fails at random: `__tests__/scheduler/exclusiveMode.test.ts` failed 2 of 8
runs under load until it waited for the scheduler's own state (#1626).

Wait for the thing itself: await the promise, wait for the mock call or the
state with `waitUntil` and `waitForCalls` from `__tests__/helpers/waitFor.ts`,
or listen to the event (a watcher's `ready`). A check that something did NOT
happen waits for what would have come first (the queued fire settling, the
state being cleared) instead of a pause. When the delay itself is the
behaviour under test, drive it with jest fake timers.

The lint rule is switched on folder by folder in `eslint.config.mjs` as each
folder's tests stop sleeping (#1627).

Enforced by:
- `flujo/no-fixed-sleep-in-tests`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
