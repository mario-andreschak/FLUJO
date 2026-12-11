# An eval model clone takes only the seeded entry's connection

The first live route check on Dec 11, 2026 cloned the owner's OpenRouter Haiku entry for every
OpenRouter model, settings included: Qwen and DeepSeek ran at effort "max", Nemotron was
refused by its provider, and FLUJO refused to save the Haiku clone because it carried a
temperature Claude 5.x does not take, which stopped the whole round. A clone now takes only
the adapter, address and key; each model runs at its own defaults unless its tier sets an
effort, and an entry FLUJO refuses is listed as not run instead of ending the round.

Enforced by:
- `scripts/harness-eval/validate-summary.test.mjs`
