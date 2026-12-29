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

A loop that looks again for a number of event-loop turns guesses too: 2,000 turns
are about 20 ms. `__tests__/ultrateam/teamRunner.test.ts` failed that way on a
busy machine. The rule reports those loops; `waitUntil` waits as long as the test
may run.

A browser check that measures places right after it opened a menu or changed the
size of the window sees them on their way: the menu still slides in, or the column
beside the talk is not back yet (both seen on December 25, 2026). Measure and
compare together in `expect(async () => { ... }).toPass()`, or wait until the
movement has ended.

A page test that uses `findBy…` or `waitFor` without a time waits up to 10 seconds, not the usual one second
(`jest.setup.ts`): on a busy machine a sheet needed longer than that to close (December 26, 2026).

A test with the real scheduler gives its automation a start far away and starts it itself. One with a start every five
minutes got a second start from the clock when it ran at 09:50 and then waited for ever (December 27, 2026).

A walk with two windows waits until the second window shows the state before the next click: for a moment it still has the
button of the state before that one. A file that another program writes is read until it is whole. A walk through many steps
has four minutes (`jest.setTimeout(240_000)`), because GitHub's Windows machines need twice as long as its Linux ones
(December 29, 2026).

The lint rule covers every file under `__tests__`, new folders included
(#1627). The few real pauses left (a model's token pace, an endurance run, a
retry of an OS check) each carry an `eslint-disable-next-line` with the reason.
A give-up timer inside `Promise.race([...])` is allowed: it bounds a wait, it
does not guess one.

Enforced by:
- `flujo/no-fixed-sleep-in-tests`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
