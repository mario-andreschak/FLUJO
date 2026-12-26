# Every call FLUJO makes to an AI is in Usage

Summaries, side questions, improving instructions and outside programs that ask an AI directly were missing in Usage,
because each place that asks an AI had to count for itself. `getCompletionAdapter` in `src/backend/services/model/adapters/index.ts`
hands out only AIs that count (`countCalls`), so a new place is counted without doing anything.

Enforced by:
- `__tests__/model/countedCalls.test.ts`
