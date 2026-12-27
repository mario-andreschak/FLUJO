# Chat deletion without teams does not load the team runtime

Deleting a chat first checks the saved team index. When none of those chats has
an open team, deletion does not load the FACTORY team runtime. This keeps data
seeding and other CommonJS maintenance programs independent of FACTORY's ESM
worker host.

Enforced by:
- `scripts/lots-of-data/seed.test.mjs`
- `src/backend/execution/flow/deleteConversations.ts`
