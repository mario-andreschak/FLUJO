# What only some of a meeting heard reaches no other AI

Private words, small groups and the notes of the person went along when a
meeting was copied, asked for a second opinion or taken as the file of the next
meeting, and FLUJO's own tool `read_conversation` told them to whoever asked, so
AIs read what was kept from them. Every message that was not for everybody has
`notForAll`. Whatever hands the talk of a meeting to an AI leaves those messages
out: copies, second opinions, files, tools and the upkeep of memories. What the
person reads or exports keeps them.

Enforced by:
- `__tests__/meetings/meetingRoom.test.ts`
- `__tests__/meetings/consultChat.test.ts`
- `__tests__/mcp/internalTools.test.ts`
- `__tests__/frontend/chat/setup/meetingPanel.test.tsx`

Verified by:
- `__tests__/enduringAgents/memoryUpkeepReading.test.ts`
