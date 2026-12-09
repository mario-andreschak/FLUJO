# "Run now" is busy while the server says so, and the server refuses a second one

The automation card kept "Run now" busy only in its own memory, so after
leaving the page and coming back a second run of the same automation could
start while the first was still going, and a run that failed to start showed
nothing (#1553). The scheduler refuses a second "Run now" of the same
automation while one is going (409 `ALREADY_RUNNING`) and reports
`manualRunning` in the status; the card keeps the button busy from that and
shows the error the service returns.

Enforced by:
- `__tests__/scheduler/overlapStrategy.test.ts`
- `__tests__/frontend/components/ExecutionCardRunNow.test.tsx`
- `runNow` in `src/backend/services/scheduler/index.ts`
