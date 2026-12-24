# What does not fit into an instruction or an answer is named, with the way to read it

An agent with memory lost what it knew without anybody noticing: its upkeep read
only the last 24 messages, notes behind one long note were left out of its
instructions, failed attempts were cut in the middle of a sentence, a search
ended at 50 notes, and pinning a 33rd note was refused.

A number may decide how much is read or shown at once. It never decides what is
lost: go on with the next part, say how much is left ("40 of 60", "3 more
notes") and name the call that reads it (`next_offset`, `attempts_of`,
`core_only`). Put the whole record away with `putAwayWholeRecords` before a
daily record is made short.

Enforced by:
- `__tests__/flow/personaInstructionContext.test.ts`
- `__tests__/flow/personaTools.test.ts`
- `putAwayWholeRecords` in `src/backend/services/enduringAgents/wholeRecords.ts`

Verified by:
- `__tests__/enduringAgents/wholeRecords.test.ts`
- `__tests__/enduringAgents/memoryWorkItems.test.ts`
- `__tests__/enduringAgents/personaDispatcher.test.ts`
- `__tests__/enduringAgents/goalRuntime.test.ts`
- `__tests__/enduringAgents/routes.integration.test.ts`

Prose: which part of a record an agent or a person still needs, and how much belongs into an instruction, needs judgment.
