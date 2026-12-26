# Passing the work on to the next step is no work, and one function knows the tools that do it

A chat goal rests when nothing gets better: the same answer twice, without any
work in between. In an agent with more than one step every turn has the tool
that passes the work on, and that counted as work, so such a goal never rested.
Fifteen places checked for that tool on their own; the goal had no such check
at all. They all ask `isHandoffToolName` in `src/shared/utils/handoffNaming.ts` now.

Enforced by:
- `flujo/handoff-name-through-helper`
- `__tests__/chat/chatGoalPolicy.test.ts`
- `__tests__/chat/chatGoalAnswerers.test.ts` (an agent with two steps)
