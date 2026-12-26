# What is gone is said in one line that brings it back

A chat, an agent, an automation or an address that names something deleted says so at once in every window, with its newest name, "Bring it back" and, where another one can do the job, "Choose another". Nothing else is ever shown in its place without a word. `goneIfNotHere` (`src/backend/services/missing/goneThings.ts`) is the only place that decides what is missing and what brings it back, and `src/frontend/components/trash/Gone.tsx` the only place that says it. Do not write another "not found" text for an agent, app, AI model, automation or machine: add the kind there.

"Choose another" under "Needs you" changes several automations and agents at once, so one line then names them and has "Undo". Undo gives back exactly what was changed, and what somebody changed since stays. Whoever writes a new way to give something another one returns with each change how it goes back (`src/backend/services/missing/replaced.ts`).

Enforced by:
- `__tests__/flow/missingThings.test.ts`
- `__tests__/frontend/components/chatList/missing.test.tsx`
- `__tests__/chat/goneInTheChat.test.ts`
- `__tests__/frontend/agents/agentsPage.test.tsx`
- `__tests__/frontend/automations/automationsPage.test.tsx`
- `__tests__/frontend/models/aiModelsPage.test.tsx`
- `__tests__/frontend/components/AppsPage/appsPage.test.tsx`
- `__tests__/frontend/components/Fleet/MachinesPage.test.tsx`
