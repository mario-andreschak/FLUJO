# Work that was cut off goes on by itself, and what may have happened already is never done again unseen

A closed FLUJO, a used-up plan or an AI that did not answer ended a run, and the person
had to write "go on". What a tool had done was gone with it, so the AI did it again.

- A call is written down before it runs, and its result as soon as it is there. Every AI
  program goes through `runToolRound` or `liveModelProjection` for that.
- A tool of FLUJO that changes nothing, or gives the same result when it runs twice, is
  listed in `ownToolEffects.ts`.
- Of any other call that was cut off nobody knows whether it finished. The AI is told so and looks
  before it does it again (`cutOffCalls.ts`). FLUJO itself never makes such a call a second time. The
  person is asked only in a chat that asks, and only when a second time would reach somebody outside:
  after a restart eleven working chats stood still until each was answered by hand.
- Never end a run because an AI takes no work for now, and never count the tries.
  `nextTryOf` says when it is asked again.
- What comes back while FLUJO closes is no result (`isClosing`).
- Never save the chat of a run whose FLUJO may still live. `takeOverInterruptedRun` decides
  that, and only one FLUJO gets it.
- A chat in memory can be older than its file, because another FLUJO with the same data
  worked in it. Call `forgetOutdatedCopy` before something is done in a chat. An error
  while a chat is read is an error, never a new, empty chat.
- What comes back from a backup or a copy rests (`bringToRest`). A chat that was cut off where it
  stands goes on by itself, and so does one that was deleted while it worked and is brought back.
- What the version before cannot read goes into a file of its own, never into a record it
  checks strictly. `readByTheVersionBefore` reads new records with the rules of 3.51.4.
- What waits in a chat is changed on what its file says at that moment (`changeSavedOutbox`), never
  on a copy in memory.
- Whoever waits for the end of a run waits until its chat is at rest (`whenAtRest`,
  `bringResult`), not until `runFlow` returns.

How it works: `docs/architecture/goes-on-by-itself.md`.

Enforced by:
- `__tests__/flow/goesOnByItselfProcess.test.ts`
- `__tests__/flow/loadInterruptedChats.test.ts`
- `__tests__/flow/waitingForPerson.test.ts`
- `__tests__/flow/whenToAskAgain.test.ts`
- `__tests__/chat/memoryAgentGoesOn.test.ts`
- `__tests__/chat/memoryAgentGivesPlaceAfterRestart.test.ts`
- `__tests__/chat/twoFlujoOneChat.test.ts`
- `__tests__/chat/undoOfAChatAtWork.test.ts`
- `__tests__/flow/whatACutOffCallDid.test.ts`
- `__tests__/approvals/needsApproval.test.ts`
- `settleCutOffCalls` in `src/backend/execution/flow/cutOffCalls.ts`
- `takeOverInterruptedRun` in `src/backend/execution/flow/interruptedRun.ts`
- `nextTryOf` in `src/backend/execution/flow/whenToAskAgain.ts`

Verified by:
- `__tests__/enduringAgents/readByTheVersionBefore.test.ts`, in the full test run
