# The debugger's Step next and Continue stay off until this tab's own step reply has landed

The server sends the live "paused" or "done" event of a step before it answers the step request,
and only that answer brings the new stop. Until #1647 the chat turned the controls back on at the
live event, so for a moment they were lit on the previous stop: a click did nothing, and on the
last step a finished run showed live controls before the panel shut. The scripted pilot trusted
those lit buttons and stepped its run to the end. A live event alone never turns the controls on
while this tab has a step request open for that conversation; pauses from an attach, where no
request is open, still do, and Stop keeps working.

Enforced by:
- `__tests__/frontend/components/ChatDebuggerStepWindow.test.tsx`
- `stepRequestConversationId` in `src/frontend/components/Chat/index.tsx`
- `stepPending` in `src/frontend/components/Chat/DebuggerCanvas.tsx`

Verified by:
- `.claude/skills/verify-flujo/SKILL.md`: step a tool-using agent in the debugger of a throwaway FLUJO
