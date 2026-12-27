# A save that waits for the disk never holds up Stop, Pause, Delete, an answer or a lock

A save that is tried again until it works can take as long as the disk stays full. Waiting for it inside a shared
lock stopped every other change, and waiting for it in Stop left a person unable to stop. Records that must not be
lost go through `HeldCollection` (`src/utils/storage/heldRecords.ts`): the newest state counts at once, is shown as
not saved yet, and is written later. `saveUntilStored` (`src/utils/durableSave.ts`) tries again only what time or a
person can clear up, and lets a lock go between two tries.

An answer goes on too: what a chat has said so far waits in memory (`saveChatLater`, `linesNotSaved`), and an agent with
memory keeps its right to work, which only another owner can take. Nothing may turn a failed save into a failed answer.
A long tool result that cannot be stored waits in memory under its address (`holdUntilStored`, `heldTexts.ts`), so the AI
can still read its middle.
Stop and "Put away" in a chat count at once as well (`savedNowOrLater`).

Enforced by:
- `__tests__/storage/heldRecords.test.ts`
- `__tests__/scheduler/schedulerService.test.ts`
- `__tests__/flow/workflowEngine.test.ts`
- `__tests__/chat/fullDiskWhileAnswering.test.ts`
- `__tests__/chat/answerOnFullDisk.test.ts`
- `__tests__/chat/endedChat.test.ts`
- `__tests__/flow/heldToolResult.test.ts`
