# A step is shown by the name the person gave it, never by the one FLUJO made up

"Went on to finish node", "You approved: Human step" and "Start Node" in a list
of choices say nothing to a person. Take the name of a step from `ownStepName`;
where it is empty, say it without a name or by the kind of step. A line that
counts what an AI did with its tools counts actions, not steps of the agent.

Enforced by:
- `__tests__/shared/stepLineOf.test.ts`
- `__tests__/frontend/chat/talk/steps.test.tsx`
- `__tests__/frontend/chat/setup/services.test.ts`
- `ownStepName` in `src/utils/shared/stepNames.ts`
