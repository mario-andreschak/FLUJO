# A chat is whole wherever a save is cut off

New message files get new names and are written before the state file names them;
files it no longer names are removed last. A rewrite of what the AI is given
counts only when its last log line was written, and messages are taken out of a
chat from the end, so a cut never leaves a hole. Keep that order when you change
how chats are saved: the test ends the process at every single change to the disk
and compares what is left with a simple list.

Enforced by:
- `__tests__/flow/chatFilesPowerCut.test.ts`
- `docs/formal/ConversationWriteHealing.tla`
- `npm run check:formal`
