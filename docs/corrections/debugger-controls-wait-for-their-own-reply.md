# Step next and Continue of the debugger stay off until it is known where the work stands now

The server sends the live "paused" or "done" event of a step before it answers
the step request, and what it saved about the new stop comes after that. Until
#1647 the chat turned the controls back on at the live event, so for a moment
they were lit on the previous stop: a click did nothing, and on the last step a
finished run showed live controls before the panel shut. Whoever trusted those
lit buttons stepped the run to its end. Now they wait until the request is
answered and the new stop is read. Until then the panel keeps showing the stop
the person let go, and Stop keeps working.

Enforced by:
- `__tests__/frontend/components/chatDetails/parts.test.tsx`
- `letGoFrom` in `src/frontend/chat/details/test/Test.tsx`

Verified by:
- `.claude/skills/verify-flujo/SKILL.md`: step a tool-using agent in the "Test" part of a chat's details in a throwaway FLUJO
