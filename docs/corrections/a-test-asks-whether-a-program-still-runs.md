# A test asks whether a program still runs, not whether it is still listed

Linux lists a program that has ended until its parent has collected it. On a busy computer that takes a moment, so a
test that looked with `process.kill(pid, 0)` right after the end failed by chance (December 28, 2026), and a release
waits for a second round of its checks then.

Enforced by:
- `flujo/process-alive-through-helper` (for tests: use `isRunning` from `__tests__/helpers/isRunning.ts`)
