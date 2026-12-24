# Chat files are opened, listed and removed only by `conversationFiles.ts`

A chat is a state file, a folder of message files, a log and a summary, saved
so that a crash at any point leaves a whole chat. Code that names one of these
folders, or loads a chat with `loadItem` or `withConversationSnapshot`, sees only a part: the state file of a
long chat has an empty `messages` list. Ask the module instead. A chat read
without its messages has a type of its own (`ConversationMetadata`), so it
cannot be saved back as an empty chat.

There is one more reader: the thread that searches the chats
(`conversationSearchWorkerSource.ts`) gets the names of the folders from the
module and reads the files itself, because the app bundle has no module a
thread could load. Whoever changes what a chat file or a log line means, or
which messages a chat shows, changes it there too.

Enforced by:
- `flujo/conversation-files-through-module`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `ConversationMetadata` in `src/backend/execution/flow/conversationFiles.ts`
- `__tests__/flow/conversationSearch.test.ts`
