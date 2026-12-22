# What a meeting owes its chat and its teams is remembered in the meeting, so a restart neither loses nor repeats it

The answers of a second opinion were copied into the chat, and a team the room voted
for was started, by code that ran once at the right moment. A restart at that moment
lost them, and starting over could do them twice. The meeting now records how far
its chat has the answers (`mirroredSeq`), and a motion names the team it started or
why none did, so the same step can run again at any time. Every message and event
has an id made from what it is about, so a repeat shows once. An answer counts as
delivered only once the chat has it saved: not while it is only in memory, and not while
it waits for a busy chat.

Enforced by:
- `__tests__/meetings/meetingTeams.test.ts`
- `__tests__/meetings/consultChat.test.ts`
- `mirrorAnswersToOriginChat` in `src/backend/execution/meeting/chatConsult.ts`
- `startAcceptedTeams` in `src/backend/execution/meeting/meetingTeams.ts`
