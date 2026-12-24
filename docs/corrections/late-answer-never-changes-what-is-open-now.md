# An answer that arrives after the person moved on never changes what they see now

The same race came back in one screen after another: a version picked earlier
replaced the one picked last (#1509), a meeting that loaded late replaced the
meeting opened since, an old Ask FLUJO answer showed up after "New Ask FLUJO
conversation", and a list of agents asked for before a save put the older
version back over it (#1970).

Give the answer one way into the page that knows what it belongs to, and drop
it there when the person has moved on. In Meetings every answer about a meeting
goes through `showMeeting` or `showMeetingError`; the list keeps its own error.
Ask FLUJO ends the session with an `AbortController` and deletes the
conversation, which is what stops the running answer on the server. The agent
list is read again when a change was saved while it was on its way: every method
of the browser's `FlowService` that saves something calls `recordSavedChange`,
and the page Agents reads through `useFreshRead`, which never shows an older
answer after a newer one.

Enforced by:
- `__tests__/frontend/components/MeetingsManager.test.tsx`
- `__tests__/frontend/components/AskFlujoDock.test.tsx`
- `__tests__/frontend/agents/agentsPage.test.tsx`
- `__tests__/frontend/services/flowRefresh.test.ts`
- `useFreshRead` in `src/frontend/hooks/useFreshRead.ts`
- `recordSavedChange` in `src/frontend/services/flow/index.ts`
- `showMeeting` in `src/frontend/components/Meetings/index.tsx`
