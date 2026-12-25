# An answer that arrives after the person moved on never changes what they see now

The same race came back in one screen after another: a version picked earlier
replaced the one picked last (#1509), a meeting that loaded late replaced the
meeting opened since, and a list of agents asked for before a save put the
older version back over it (#1970).

Give the answer one way into the page that knows what it belongs to, and drop
it there when the person has moved on. In the chats, meetings among them, every
answer is kept under the chat it belongs to, and a page shows only its own.
The agent list is read again when a change was saved while it was on its way:
every method of the browser's `FlowService` that saves something calls
`recordSavedChange`, and the page Agents reads through `useFreshRead`, which
never shows an older answer after a newer one.

Enforced by:
- `__tests__/frontend/agents/agentsPage.test.tsx`
- `__tests__/frontend/services/flowRefresh.test.ts`
- `useFreshRead` in `src/frontend/hooks/useFreshRead.ts`
- `recordSavedChange` in `src/frontend/services/flow/index.ts`
- `__tests__/frontend/chat/setup/setupSheet.test.tsx`
