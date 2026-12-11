# FLUJO's own model-facing text grows only with a visible ceiling change

Every step pays for FLUJO's system part and its own tool texts on every request, and
on small models each extra line competes with the task (#1701). Text was added for
one model's failure and stayed for all. The sizes of the system part with every
section, FLUJO's own tool definitions, the chat-goal turn, the turn-budget landing and
the Ask FLUJO prompt are measured from the real builders and held to ceilings in
`scripts/harness-size.json`: growth needs a raised ceiling in the same pull request,
and a shrink is kept with `npm run check:harness-size -- --write`.

Enforced by:
- `__tests__/architecture/harnessSize.test.ts`
- `npm run check:harness-size`
