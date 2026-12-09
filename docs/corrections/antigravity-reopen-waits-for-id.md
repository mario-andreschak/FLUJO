# A reopened Antigravity conversation gets only the new messages after agy confirms it resumed or loaded that very session; when it did not, the whole conversation goes into a new session

`session/resume` and `session/load` answer with an error for a session agy no
longer has. FLUJO then opens a new session and sends the whole conversation in
the same call, never just the latest message into an empty one.

Enforced by:
- `__tests__/model/antigravityCliSessionResume.test.ts`
- `__tests__/model/antigravityAcpPool.test.ts`
- `__tests__/model/antigravityCliIntegration.test.ts`
