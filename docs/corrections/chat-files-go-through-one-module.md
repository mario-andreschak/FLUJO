# Chat files are read and written only through the conversation files module

Segments, snapshots, logs and summaries form one crash-safe chat. Naming or
opening one of their folders elsewhere lets backup, restore, deletion or
recovery miss part of a chat when the format changes.

Enforced by:
- `flujo/conversation-files-through-module`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `conversationStateFiles` in `src/backend/execution/flow/conversationFiles.ts`
