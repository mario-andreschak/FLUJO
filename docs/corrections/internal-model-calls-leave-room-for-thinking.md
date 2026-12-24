# FLUJO's own model calls send a cap that leaves room for the model's thinking, never a fixed number

Decisions sent 400 tokens, session summaries and compaction 4000, Improve agents
4096. A model that thinks counts its thinking inside that cap, used all of it
and came back with no answer (#1701, the same failure as #1495 for steps). The
caller now says how much room the answer needs (`answerTokens`), and
`internalOutputCap` adds the room the model's thinking level needs. The cap
counts as a default, so a reply that still ends at it is retried with a larger
one. Claude models that take Effort get 32000 when no Effort is set, because
they think on their own.

Enforced by:
- `flujo/no-literal-output-cap`
- `__tests__/backend/services/model/adapters/maxTokens.test.ts`
- `__tests__/flow/modelDecision.test.ts`
- `internalOutputCap` in `src/backend/execution/flow/handlers/maxTokens.ts`
