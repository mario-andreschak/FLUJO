# An answer that no wait makes better ends the run at once, with its reason

An automation used an AI whose address was this very FLUJO and whose name nobody had. FLUJO never ended the stream of
such a request, and an error in a stream named neither its status nor its reason, so the run asked again for ever.

- Every request that FLUJO answers gets an end, also when its run ended before the first step, and an error says in a
  stream what it says in one answer: `status`, `code` and `transient`, whether asking again can help (`runFailure` in
  `src/app/v1/chat/completions/chatCompletionService.ts`). The run that asked reads them (`providerErrorShape.ts`).
- FLUJO knows a request that comes back to it, over whatever address, by a number only it knows (`src/backend/services/model/ownRequests.ts`).
  An AI that asks itself again and again gets the answer that it asks itself.

Enforced by:
- `__tests__/chat/aiAtOwnAddress.test.ts`
