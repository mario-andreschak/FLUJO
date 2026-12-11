# A newer version of a model family keeps the controls of the version before it, and a model without a Creativity control never receives a temperature

Effort was gated by a list of exact names, so claude-sonnet-5, claude-haiku-5.5
and gpt-6 lost the Effort control and saving one was refused (#1701). Claude
models are now matched by family and version, OpenAI's reasoning models by
"GPT-5 onwards". A model without a Creativity control keeps a temperature it
was saved, copied or installed with, and saving never fails on it (refusing it
broke an evaluation's copy of an OpenRouter Haiku 5.5 entry); no request carries
a temperature to such a model, whoever asked for it.

Enforced by:
- `__tests__/model/modelConfigurationCapabilities.test.ts`
- `__tests__/backend/services/model/adapters/creativityGuard.test.ts`
- `__tests__/model/emptyCompletionGuard.test.ts`
- `claudeTakesEffort` in `src/shared/types/model/modelGenerations.ts`
- `requestTemperature` in `src/shared/types/model/provider.ts`
