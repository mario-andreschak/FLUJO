# An answer that arrives after the person moved on never changes what they see now

The same race came back in one screen after another: a version picked earlier
replaced the one picked last (#1509), a meeting that loaded late replaced the
meeting opened since, and an old Ask FLUJO answer showed up after "New Ask
FLUJO conversation" (#1970).

Give the answer one way into the page that knows what it belongs to, and drop
it there when the person has moved on. In Meetings every answer goes through
`showMeeting` or `showMeetingError`. Ask FLUJO ends the session with an
`AbortController`, which also stops the running answer.

Enforced by:
- `__tests__/frontend/components/MeetingsManager.test.tsx`
- `__tests__/frontend/components/AskFlujoDock.test.tsx`
- `__tests__/frontend/components/FlowVersionHistoryRace.test.tsx`
- `showMeeting` in `src/frontend/components/Meetings/index.tsx`
