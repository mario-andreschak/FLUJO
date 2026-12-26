# A message to an agent with memory asks the disk each question once

Every question about an agent with memory took its own lock, each lock looked at all folders again, and each record was
saved for itself: about 10,000 calls to the disk for one message, a pause of seconds on Windows (#2132). A lock is kept
for the next question of the same process and given back when another one asks for it (`withPersonaRuntimeLock`). Whoever
holds it reads each file once (`LockedFiles`), and what was read without it is asked again only when a file it came from
changed (`UnchangedAnswers`). What belongs together is saved in one piece, in an order that a kill in between leaves
whole (`saveTogether`). Work on a goal still saves every step at once, because Claude Code and Codex begin only from the
saved chat (`beginsFromSavedChat`). Ask for a record by its id instead of listing all of them, so that an agent that has worked for
years needs no more than a new one.

Enforced by:
- `__tests__/chat/diskCallsOfAMessage.test.ts`
- `__tests__/chat/memoryAgentKilledWhileSaving.test.ts`
- `__tests__/flow/lowLatencySaves.test.ts`
- `__tests__/workspace/keptPersonaLock.test.ts`
- `__tests__/workspace/knownUnderTheLock.test.ts`
- `__tests__/workspace/savedTogether.test.ts`
- `__tests__/utils/unchangedAnswer.test.ts`
