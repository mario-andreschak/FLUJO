# Work the person holds before a step looks held everywhere, and nothing drops it without a word

A paused chat had a turning sign and a counting clock beside the held step,
after a restart it looked finished, and a message written into it threw the held
work away (found by a person working in FLUJO for five days, December 2026). The
list, the talk and "Details" read it from the one place that knows it: the run,
or after a restart the saved chat.

Enforced by:
- `__tests__/chat/heldWork.test.ts`
- `__tests__/frontend/chat/talk/cards.test.tsx`
- `heldRunOf` in `src/backend/execution/flow/pausedWork.ts`
