# Antigravity effort levels come from the model list agy sends over ACP, never from a FLUJO table someone must keep checking

agy lists one entry per level ("gemini-3.1-pro-high", "Gemini 3.1 Pro (High)")
in its `session/new` reply. FLUJO folds them into one model with its levels and
sets the level with `session/set_config_option`; a level agy does not offer, or
one agy lowers on its own after a model switch, is an error naming the levels
agy offers. The real-agy suite fails when agy's refusal names other levels than
FLUJO derived.

Enforced by:
- `__tests__/model/antigravityEffort.test.ts`
- `__tests__/model/antigravityAcpPool.test.ts`
- `__tests__/model/antigravityCliIntegration.test.ts`
- `groupAntigravityEfforts` in `src/shared/types/model/antigravityEffort.ts`
