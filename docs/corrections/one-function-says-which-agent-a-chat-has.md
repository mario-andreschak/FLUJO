# `agentOfChat(chat)` alone says which agent a chat works with

About twenty places each decided for themselves: the copy the chat holds, else
the saved agent. When a chat could change who answers, every one of them had to
know the new rule, and some still showed or ran the agent from before. They all
ask `src/backend/execution/flow/chatSetup/agentOfChat.ts` now.

Enforced by:
- `flujo/agent-of-chat-through-helper`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
