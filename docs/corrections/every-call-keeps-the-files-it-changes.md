# Only callTool asks an app for a tool, because it keeps the files before the call

Files were kept beside the callers: a step of an agent did it, in a git folder.
Tools an AI fetched during the chat, other programs and commands had no part in
it, so FLUJO said "No file was changed" after an AI had overwritten a letter,
and could not bring it back. Whatever a new way of calling a tool looks like, go
through `mcpService.callTool`. It ends in `callTool`, where the files are kept.

What FLUJO cannot see is said in the list ("Commands may have changed other files
too"). A list that is empty only because nobody looked is worse than no list.

Enforced by:
- `__tests__/earlierFiles/earlierFiles.test.ts`
- `keepFilesOfCall` in `src/backend/services/earlierFiles/filesOfCall.ts`

Verified by:
- `npm run journey:files`
