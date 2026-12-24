# Chat files are opened, listed and removed only by `conversationFiles.ts`

A chat is a state file, a folder of message files, a log and a summary, saved
so that a crash at any point leaves a whole chat. Code that names one of these
folders, or loads a chat with `loadItem` or `withConversationSnapshot`, sees only a part: the state file of a
long chat has an empty `messages` list. Ask the module instead. A chat read
without its messages has a type of its own (`ConversationMetadata`), so it
cannot be saved back as an empty chat.

Enforced by:
- `flujo/conversation-files-through-module`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `ConversationMetadata` in `src/backend/execution/flow/conversationFiles.ts`
