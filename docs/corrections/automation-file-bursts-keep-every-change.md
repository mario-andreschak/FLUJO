# File automation bursts keep every matching change

A debounce may divide a large burst into bounded batches, but it must drain every matching change instead of discarding the overflow.

Enforced by:
- `__tests__/scheduler/fileWatchTrigger.test.ts`
- `__tests__/scheduler/startLine.test.ts`
