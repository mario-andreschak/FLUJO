# Work that goes one after the other per key goes through `oneAfterTheOther`

Thirty places had written the same queue by hand: look up the last turn, go on
whether it ended well or not, store the new one, take it away if it is still
the last. A fix in one of them never reached the others, and while they were
being replaced the meeting rooms arrived with the next copy.

A queue that does more, because who waits can leave it or because the turn is
held until it is given back, stays its own and says so on its line.

Enforced by:
- `flujo/queue-through-helper`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `__tests__/utils/oneAfterTheOther.test.ts`
