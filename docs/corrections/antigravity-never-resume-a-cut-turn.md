# An Antigravity turn cut by a crash is never continued: its checkpoint is dropped before the turn prompts, and its agy conversation is deleted before agy starts again, because agy finishes a cut turn on its own

Resuming a session whose turn was cut by a crash makes agy call the model again
with no prompt open. Worse, every new agy worker on the same profile resumes
such a conversation by itself at startup ("Resuming 1 conversation(s)
interrupted by server restart" in agy's log), even when FLUJO never asks for
it. So FLUJO:

- drops a conversation node's checkpoint right before the turn prompts and
  saves it only after a clean end, so the next turn never resumes a cut one (a
  turn that never sent its prompt keeps the checkpoint and its session);
- marks a running turn on disk (`<profile>/running-turns/<session>`) before the
  first prompt and clears the mark when the turn ends cleanly;
- deletes the conversation of a cut turn as soon as its agy ends, and before
  every agy start deletes the conversation of each marked turn whose FLUJO
  process is gone or whose mark is older than 15 minutes (a turn another
  running FLUJO process holds stays, and a reused process id cannot keep a
  cut turn alive);
- closes a resumed session in which agy acts before a turn holds it.

A session whose turn ended cleanly keeps its conversation when its worker
closes, also during a sign-in reset, so the next turn still continues it.

Enforced by:
- `__tests__/model/antigravityCliSessionResume.test.ts`
- `__tests__/model/antigravityAcpSession.test.ts`
- `__tests__/model/antigravityAcpPool.test.ts`
- `__tests__/model/antigravityAcpProfile.test.ts`
- `__tests__/model/antigravityCliIntegration.test.ts`
