# Every method of every API route calls `assertUnlocked` before it reads workspace data, unless it is on the reviewed list of routes that must work while locked

A new route that skips it serves workspace data while the workspace is locked.
One method that asks does not cover the others in the same file: three DELETE and
GET handlers answered while locked next to a guarded POST (#1970).
After any route change, `npm run check:routes` runs this and the other route checks.

Enforced by:
- `__tests__/encryption/lockGate.test.ts` (its ALLOWLIST holds the reviewed exceptions)
