# An archived request to an AI holds only what the chat did not hold yet

Every request used to be archived whole, so a chat wrote its complete history again for each answer, and fixed
size limits then refused requests that were too large to copy. Text, tool definitions and pictures now go
through `writeRequest` in `src/backend/execution/flow/modelTurnRequest.ts`, which stores each piece once per chat.
Never write a copy of the request, or of the chat, beside it, and never add a size limit there: large things are
read and written in pieces ([format](../performance/model-turn-archive.md)).

Enforced by:
- `__tests__/flow/modelTurnArchive.test.ts`
- `__tests__/flow/modelTurnArchiveAdapters.test.ts`
