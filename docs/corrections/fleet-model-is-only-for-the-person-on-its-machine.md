# A model used from another machine is only for the person on this machine

A Fleet model acts with this machine's link to another machine. The review of
#1954 found that a linked machine with only the `models` right could ask for
"Claude Haiku · C" by its name and make this machine run machine C's tools
with this machine's rights on C, and that an outside app with "Allow direct
model calls" could do the same. Work a linked machine started now never runs
a Fleet model, an outside app's direct model call never finds one, and a
fallback policy skips such members for them. This also keeps two machines
from asking each other in a circle.

Enforced by:
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/model/generateChatCompletion.test.ts`
- `__tests__/model/fallbackPolicy.test.ts`
- `fleetModelRefusal` in `src/backend/services/model/adapters/fleetAdapter.ts`
- `callerMayUseModel` in `src/backend/services/model/callers.ts`
