# A finished answer always counts: nothing Codex, Claude Code or Antigravity leaves open or sends in an unknown form may turn it into an error

A Codex run of 107 minutes and 911 tool calls wrote its complete last answer and
was then marked as failed: "Codex completed with unresolved MCP work". Codex had
not said "completed" for one tool call. FLUJO had about twenty checks like this
one. Each ended the run over something that only surprised FLUJO, and none of them
protected the person.

- When the AI says the turn is over, or its connection ends right after the last
  answer, the answer counts. An answer from before a newer message of the person or
  a newer tool call is not the last one, also when FLUJO looks the turn up after a
  lost connection.
- A tool call without an answer is written down as "not known, it may already have
  taken effect" (`answerOpenToolCalls`), right behind the call. A late answer is
  ignored. The call's running work is told to stop.
- When the AI's own record of the conversation can then differ from FLUJO's, the
  next turn starts from the saved chat (`onNotResumable`, `sessionReusable`). So
  does a Codex conversation that cannot be resumed or branched, as long as Codex
  has not got the new message.
- A doubled, late, unknown or unreadable message is skipped, with one line in the
  log for each kind and never its content.
- Limits on the size and number of messages do not end a run. Codex waits until
  FLUJO has caught up with reading.

Only this still ends a Codex run: Codex acts without FLUJO's tools
(`assertCodexActsThroughFlujo`), it starts with another model, conversation or
permission than asked for, the person's own limit of rounds is reached, or FLUJO
cannot find out whether Codex already has a message (sending it again could do
the work twice). Before you add a `throw` to a running turn, ask what harm it
keeps from the person. If the answer is "none", skip or heal. Native Original runs
and the check of a new Codex version stay strict: they exist to prove the details.

Enforced by:
- `__tests__/model/codexAppServerRecovery.test.ts` ("a finished answer is never lost", "an open question outlives its connection")
- `__tests__/model/codexAppServerThread.test.ts`
- `__tests__/model/codexAppServerProcess.test.ts` (big messages, many requests)
- `__tests__/model/codexAdapter.test.ts`
- `__tests__/model/claudeSubscriptionSdkBoundary.test.ts`
- `__tests__/model/claudeSessionResume.test.ts`
- `__tests__/model/antigravityCliAdapter.test.ts`
