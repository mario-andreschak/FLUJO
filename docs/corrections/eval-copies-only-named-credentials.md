# An eval round gets only the credentials it names, and never pays OpenRouter on its own

On Dec 11, 2026 eval rounds for #1701 ran OpenRouter models with an OpenRouter key from the
owner's data folder. That credit belongs to try.flujo.com.co, and the owner allows no OpenRouter
spending for #1701. The key reached the throwaway FLUJO because a round named it with
`--credential openrouter=…`; nothing else the owner keeps may reach one.

The runner copies only the model entries named with `--credential`, the global variables those
entries refer to, and the key that unlocks them, all still encrypted: no other model entry,
variable or file. A tier row or a labelled stand-in that needs OpenRouter is listed as not run,
with the reason, unless an OpenRouter credential is named.

Enforced by:
- `scripts/harness-eval/validate-summary.test.mjs`
