# Every setting FLUJO starts Codex with must be accepted by the bundled Codex itself

Codex refuses to start when it does not know a `-c` setting. It also splits the
name of a setting at every dot, so a path or other text of the user belongs in
the value, never in the name. A list of allowed names kept in a test missed
that; `expectCodexAcceptsOverrides` starts the real program instead.

Enforced by:
- `__tests__/model/codexAdapter.test.ts`
- `__tests__/model/codexAppServerThread.test.ts`
- `__tests__/model/codexNativeStartup.test.ts`
- `__tests__/model/codexRuntimeUpdate.test.ts`
- `expectCodexAcceptsOverrides` in `__tests__/model/fixtures/codexAcceptsOverrides.ts`
