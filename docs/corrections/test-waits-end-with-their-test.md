# A wait in a test ends with the test, not with a time of its own

A wait with its own `timeoutMs`, such as `waitUntil(reached, { timeoutMs: 15_000 })`, gives up on a busy computer
although nothing is wrong. `waitUntil` in `__tests__/helpers/waitFor.ts` waits without a time of its own until the test
ends, and then writes down what it waited for. A test file that works with a real server gets enough time with
`jest.setTimeout` (at least `180_000`). A time stays only where that time itself is what the test checks, with an
`eslint-disable-next-line` that gives the reason.

`jest.setup.ts` already gives every test 120 seconds and every page wait (`waitFor`, `findBy*`) 30 seconds. A shorter
or equal limit on `jest.setTimeout`, `it`, `test`, a hook or `configure({ asyncUtilTimeout })`, or a `{ timeout }` on a
Testing Library wait, only cuts a slow machine short, so leave that number out unless the test needs longer.

Enforced by:
- `flujo/test-waits-without-times`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
