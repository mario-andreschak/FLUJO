# A second opinion does no more than the chat it was asked in

Whoever was asked for an opinion ran with "Don't ask" and in no folder, so it deleted files without a question in a chat
that says "Ask when it matters", and did not find the files the talk was about. It now works in the folder of that chat,
reads and searches by itself, and asks in that chat before everything else (level `looks`). Those in a meeting ask as it
was chosen for the meeting. `levelOfMeeting` says it for everybody who takes part; never write a level beside it.

Enforced by:
- `__tests__/meetings/consultChat.test.ts`
- `__tests__/meetings/meetingRoom.test.ts`
- `__tests__/flow/waitingForPerson.test.ts`
- `__tests__/approvals/needsApproval.test.ts`
