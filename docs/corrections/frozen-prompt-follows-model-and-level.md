# A step's frozen prompt is rebuilt when its model changes or its guidance level drops to Full, and kept byte for byte otherwise

The frozen prompt (#249) was keyed by step only, so a step moved to another
model kept the first model's prompt. It now records the model and guidance
level it was built with. A Light upgrade waits for the next chat or Persona
Activity, so an update never empties every cache at once; a prompt frozen
before guidance levels counts as Full.

Enforced by:
- `__tests__/flow/frozenPromptGuidance.test.ts`
- `resolveFrozenStepPrompt` in `src/backend/execution/flow/systemPromptFreeze.ts`
