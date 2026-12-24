# The page AI models

`page.tsx` only holds the scrolling frame. Everything else is in `src/frontend/components/models/page/`:

| File | What it does |
|---|---|
| `AiModelsPage.tsx` | puts the list, the details, the "Add an AI" sheet and the messages with Undo together |
| `useModels.ts`, `modelsStore.ts` | the saved AIs and the person's changes: shown at once, saved one after the other through `PATCH /api/model/{id}`, kept and tried again while FLUJO is away |
| `useModelAddress.ts` | what is open stands in the address (`?edit=`, `?add=`) |
| `modelOrder.ts` | order, stars, folders and what a drop changes; the first AI answers new chats |
| `modelFacts.ts`, `modelState.ts` | whose plan or key an AI uses, what is left of it, what is missing |
| `ModelList.tsx`, `ModelRow.tsx`, `ListTools.tsx` | the list, its search, "Show" and the bar for several chosen ones |
| `ModelDetails.tsx`, `MainSettings.tsx`, `MoreSettings.tsx`, `OrderSettings.tsx` | the details; each field saves itself |
| `ConnectionForm.tsx`, `connectionDraft.ts` | service, address, key and model, the one part with a Save button |
| `AddModelSheet.tsx` | the ways to add an AI; the pages of the services are those of the new chat page (`src/frontend/chat/setup`) |

What a person can do here is listed in `docs/feature-map/ai-setup.md`.
