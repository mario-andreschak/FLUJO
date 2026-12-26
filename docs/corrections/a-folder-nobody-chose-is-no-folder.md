# A folder nobody chose is no folder: work without a folder of its own never takes the one that was used last

A chat, meeting or automation without a note about its folder worked in the
project somebody opened last, and the first tool wrote that down for good. The
page said "No folder" while the AI read and changed files there. Work started by
a chat now takes the folder of that chat (`copyFolderOfChat`, `inFolderOfAsker`),
and everything else has none: `folderOfWork` answers only with a folder a person
chose. What an older FLUJO wrote down stays, and its automations get the folder
of their latest run when FLUJO starts.

Enforced by:
- `__tests__/projects/projectStore.test.ts`
- `__tests__/projects/foldersForToolCall.test.ts`
- `__tests__/meetings/modelParticipants.test.ts`
- `__tests__/meetings/meetingTeams.test.ts`
- `__tests__/flow/behaviorToolInvocation.test.ts`
- `__tests__/scheduler/folderFromBefore.test.ts`
