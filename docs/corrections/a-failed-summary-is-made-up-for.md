# A failed summary is made up for: the next fold summarizes every turn since the last summary that worked

A fold goes on when its summary request fails. It used to keep the old summary
but move the boundary, so the next fold summarized only its own turns and the
ones in between were in no summary, ever (#1877). The checkpoint now records
`summarizedThroughId` and says so when the summary is behind. While it makes up
for them, one failed request is not a refusal: a part of its turns is asked for
again, and only a part that fails twice before a later request works is left out.

Enforced by:
- `summarizeFolded` in `src/backend/execution/flow/context/turnContext.ts`
- `__tests__/model/turnContext.test.ts`
