# A start does not forget the lists FLUJO keeps

After every start the first look at the tickets, at an agent with memory or at
what waits for a person read everything there is, because each list was kept in
memory only. A list that answers a page is a `collectionIndex` (or a
`FolderIndex` of its own): it is saved, there at once after a start, and
compared with the files beside the answer. Do not write a new one.

Enforced by:
- `__tests__/utils/folderIndex.test.ts`
- `__tests__/utils/collectionIndex.test.ts`
- `__tests__/flow/conversationIndex.test.ts`
- `__tests__/flow/openMattersAtOnce.test.ts`
- `__tests__/flow/openMattersReadOnce.test.ts`

Verified by: `__tests__/enduringAgents/personaRecordIndex.test.ts`
