# A model its service does not have any more stands under "Needs you", with the way on

On January 1, 2027, ChatGPT did not have gpt-5.6-terra any more. Fifteen agents used it, each
failed by itself, and "New agent" said only "Visual flow generation failed". Only the answer of
the service counts as proof: a list that is empty, old or lacks a hidden model proves nothing.
One change of the AI puts right all that uses it, and nothing changes without the person. What
an AI answered instead of its work reaches the person through `normalizeChatError`.

Enforced by:
- `__tests__/model/goneModels.test.ts`
- `__tests__/flow/visualGeneration.test.ts`
- `__tests__/frontend/components/chatList/missing.test.tsx`
- `__tests__/frontend/agents/agentsPage.test.tsx`
- `noteModelAnswer` in `src/backend/services/model/goneModels.ts`
- `isModelGone` in `src/shared/noSuchAi.ts`
