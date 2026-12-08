# Choosing the model turn that is already open does nothing

The turn bar's wheel and arrow keys clamp at the first and last turn, so
running past an end chose the open turn again. The chat cleared that turn's
details, but the loader only reruns when a different turn is chosen, so the
history area went blank until the user clicked another turn (#1499 follow-up).
Both the bar and the chat's `onSelect` ignore the turn that is already open.

Enforced by:
- `__tests__/frontend/components/ModelTurnTimeline.test.tsx`
- `selectIndex` in `src/frontend/components/Chat/ModelTurnTimeline.tsx`
