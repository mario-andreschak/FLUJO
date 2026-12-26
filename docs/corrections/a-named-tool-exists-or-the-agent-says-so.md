# An agent only gets apps and tools that exist, and a missing one is said before it runs

An AI that built an agent wrote the name of an app or a tool from memory. The
agent was saved, its automation ran and did nothing. The words of an AI are
read with `toolMeant`, which knows every way a tool is written; what it does not
find is refused with the closest names. An automation asks `appProblemOf`
before it is switched on and says which app is missing.

Enforced by:
- `__tests__/flow/agentApps.test.ts`
- `toolMeant` in `src/utils/shared/toolMeant.ts`
- `appProblemOf` in `src/backend/services/flow/appsAgentsNeed.ts`
