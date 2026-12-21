# A step has no round limit unless its author sets one, because FLUJO runs agents for days and a hidden default stopped long work that was still making progress

FLUJO used to give every AI step a default of 255 tool rounds (raised from 30,
then 50). A two-hour Antigravity chat building a feature hit it and stopped
with a summary although nothing was wrong. Codex had a hidden 128 of its own.

There is no default any more: `roundLimit` reads only a limit set on the step
or its model, and `resolveEffectiveMaxTurns` returns `undefined` for none. The
old constant is gone, so no code can fall back to a number. Work that makes no
progress is still stopped by the run guard (passes without tool work) and the
repeated-call guard, which do not count rounds.

Enforced by:
- `__tests__/model/maxTurnsResolution.test.ts`
- `__tests__/flow/runPassGuard.test.ts`
- `__tests__/flow/toolRoundNotice.test.ts`
- `roundLimit` in `src/shared/types/model/model.ts`
