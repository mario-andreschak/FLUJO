# A setting that was saved never turns old again

FLUJO keeps some settings in memory for a while, so not every step reads the disk. A read
that began before a save and ended after it put the old value back, and the page and the
next runs used it for up to a minute. Keep such a setting with `keptSetting` and tell it
what was saved; do not write another `Map` with a time next to a value.

The browser check that saw it sent the late read by accident: Playwright's `waitForFunction`
goes on at once with an `async` function, because the promise counts as true. Lint refuses that.

Enforced by:
- `no-restricted-syntax` in `eslint.config.mjs` (`waitForFunction` with an `async` function)
- `keptSetting` in `src/utils/keptSetting.ts`
- `__tests__/utils/keptSetting.test.ts`
- `__tests__/api/toolResultLimitRoute.test.ts`
