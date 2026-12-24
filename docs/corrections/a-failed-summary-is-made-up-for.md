# A failed summary is made up for: the next fold summarizes every turn since the last summary that worked

A fold goes on when its summary request fails. It used to keep the old summary
but move the boundary, so the next fold summarized only its own turns and the
ones in between were in no summary, ever (#1877). The checkpoint now records
`summarizedThroughId` and says so when the summary is behind.

Enforced by:
- `summarizeFolded` in `src/backend/execution/flow/context/turnContext.ts`
- `__tests__/model/turnContext.test.ts`
