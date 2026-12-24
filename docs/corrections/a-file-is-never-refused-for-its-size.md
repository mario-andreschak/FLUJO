# A file, text or list is never refused or cut because of its size

A file goes to FLUJO in parts and only the free disk space limits it. A long
text is kept whole and passed as an address plus its first part. A long list is
read to its end or handed out page by page. A file is read piece by piece and
its text goes to the disk, one file at a time, so memory never decides what is
kept; when a part is missing the person and the AI are told. A message is never
sent without its files: they are kept with the chat first. A backup or a move
to another computer streams, goes on after an interruption, waits for room on a
full disk and names what it left out and why.

Enforced by:
- `__tests__/api/uploadsRoute.test.ts`, `__tests__/api/chatAttachmentsRoute.test.ts`
- `__tests__/flow/storedResultSearch.test.ts`, `__tests__/flow/mcpResourceTools.test.ts`, `__tests__/mcp/mcpSkillTools.test.ts`
- `__tests__/chat/chatAttachmentPrepare.test.ts`, `__tests__/workspace/snapshotArchive.test.ts`
- `__tests__/frontend/utils/uploadInParts.test.ts`, `__tests__/frontend/utils/keepAttachments.test.ts`
- `__tests__/frontend/components/ChatFilesNotKept.test.tsx`
- `__tests__/packages/importManifest.test.ts`
- `__tests__/settings/backupsOfAnySize.test.ts`, `__tests__/enduringAgents/personaRecoveryOfAnySize.test.ts`
