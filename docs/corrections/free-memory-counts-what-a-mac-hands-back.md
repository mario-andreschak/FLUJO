# Free memory includes what a Mac hands back at once

A Mac fills its memory with files it has read and gives it back the moment a program asks. Node counts it as taken. On
December 25, 2026 a Mac with 4 GB to spare said 110 MB: Antigravity runs waited for 320 MB until their deadline, and four
tests of the full check hung.

Ask `freeMemoryBytes()` or `measuredFreeMemoryBytes()` from `@/utils/freeMemory`, never `os.freemem()` or
`process.availableMemory()`.

Enforced by:
- `flujo/free-memory-through-helper`
- `__tests__/utils/freeMemory.test.ts`
