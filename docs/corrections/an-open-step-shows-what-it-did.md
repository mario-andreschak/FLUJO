# An open step shows what it did, not the text of a program

Whoever opened a step read `{"command": ...}` and an output on one line full of `\n`, and
a changed file had no changed lines. `whatStepDid` turns every kind of step into the
command with its output, the changed lines or what was found. The talk and "Steps" both
show that; what the tool got and gave word for word stands behind "Show details".

Enforced by:
- `__tests__/shared/whatStepDid.test.ts`
- `__tests__/frontend/chat/talk/steps.test.tsx`
