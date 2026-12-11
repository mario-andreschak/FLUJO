# Eval rounds measure Claude on Haiku 5.5, and an OpenRouter row runs only with its price reported

The owner decided that every Claude measurement for #1701 runs on Haiku 5.5, never Opus,
Sonnet or Fable: numbers from a generation's smallest model on a route group stand for its
larger siblings there, and #1190 and #1191 failed on exactly those small models. The tier
list asked for Sonnet, Opus and Fable on the Claude subscription. The runner now refuses a
tier list that asks for another Claude model, stand-ins included.

The same round found that FLUJO's OpenRouter adapter dropped the price OpenRouter reports,
so the `--max-usd` limit saw nothing. The adapter keeps the price, and an OpenRouter model
whose sign-in check comes back without one is not run.

Enforced by:
- `scripts/harness-eval/validate-summary.test.mjs`
- `__tests__/model/openaiResponsesAdapter.test.ts`
