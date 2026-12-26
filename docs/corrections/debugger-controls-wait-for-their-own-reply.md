# "Next step" and "Go on" stay off until the server has answered

The server sends the live "paused" or "done" event of a step before it answers
the step request, and what it saved about the new stop comes after that. Until
#1647 the chat turned the controls back on at the live event, so for a moment
they were lit on the previous stop: a click did nothing, and on the last step a
finished run showed live controls before the panel shut. Whoever trusted those
lit buttons stepped the run to its end. Now the live event itself says what
comes next (`held`), and the buttons wait until the request is answered.

Enforced by:
- `__tests__/frontend/chat/talk/cards.test.tsx`
- `isBusy` in `src/frontend/chat/talk/cards/HeldCard.tsx`

Verified by:
- `.claude/skills/verify-flujo/SKILL.md`: step a tool-using agent under "Details" → "Steps" of a chat in a throwaway FLUJO
