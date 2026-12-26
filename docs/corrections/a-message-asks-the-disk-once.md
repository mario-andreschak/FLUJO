# A message to an agent with memory asks the disk each question once

Every question about an agent with memory took its own lock, and each lock looked at all folders again: about 10,000 calls
to the disk for one message, a pause of seconds on Windows (#2132). A lock is kept for the next question of the same
process and given back when another one asks for it (`withPersonaRuntimeLock`). What was read under a lock is asked again
only when a file it came from changed (`UnchangedAnswers`).

Enforced by:
- `__tests__/chat/diskCallsOfAMessage.test.ts`
- `__tests__/workspace/keptPersonaLock.test.ts`
- `__tests__/utils/unchangedAnswer.test.ts`
