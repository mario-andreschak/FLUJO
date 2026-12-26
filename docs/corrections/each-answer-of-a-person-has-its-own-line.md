# Each answer of a person has its own line, and what is drawn is what happens

A line drawn for "after a no, go back" became a line in both directions between
the two steps, so a yes went back too and the agent asked again without end.
Read what a line means only from `src/utils/shared/stepWays.ts` and change ways
only in `wayEdits.ts` of the editor. One line never stands for two answers. Never
change an agent that was saved like that without asking.

Enforced by:
- `__tests__/flow/linesOfAPerson.test.ts`
- `__tests__/frontend/agents/wayEdits.test.ts`
