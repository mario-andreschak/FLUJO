# An Antigravity checkpoint is dropped before the turn prompts and saved only after a clean end, because agy continues a cut turn on its own when its session is resumed

Resuming a session whose turn was cut by a crash makes agy call the model again
with no prompt open. FLUJO therefore never resumes such a session: the next
turn starts a new session with the whole conversation, and activity agy shows
in a resumed session before a turn holds it closes that session.

Enforced by:
- `__tests__/model/antigravityCliSessionResume.test.ts`
- `__tests__/model/antigravityAcpSession.test.ts`
- `__tests__/model/antigravityAcpPool.test.ts`
- `__tests__/model/antigravityCliIntegration.test.ts`
