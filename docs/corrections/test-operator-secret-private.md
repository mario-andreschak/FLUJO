# Tests create the operator secret file private

FLUJO refuses an operator secret that other accounts can read on macOS and
Linux, but not on Windows. Four chat tests wrote it with default permissions,
passed on Windows and failed in CI on the other systems (PR #1450).

Enforced by:
- `__tests__/architecture/privateOperatorSecret.test.ts`
- `provisionOperatorSecret` in `__tests__/fixtures/operatorSecret.ts`
