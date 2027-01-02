# A throwaway FLUJO started by `flujo-drive launch` never inherits the variables of the FLUJO whose shell started it, and stops itself when it does not serve from its own data folder

An agent working inside FLUJO runs its shell with the host's `FLUJO_PARENT_DATA_DIR`,
`FLUJO_ENCRYPTION_SECRET`, `PORT` and the rest. `FLUJO_PARENT_DATA_DIR` wins over
`FLUJO_DATA_DIR`, so the "throwaway" opened the live data of the cloud harness,
reseeded its built-in agent and started second copies of its tool servers.
`instanceEnv` in `scripts/flujo-drive.mjs` drops `HOST_INSTANCE_VARIABLES`, and
`launch` checks the `mcpServersDir` that `/api/cwd` reports with `dataFolderVerdict`
before it says "Ready": a server that reports no folder is waited on, not taken
for the throwaway, because a check may send it a key next. A new variable
through which FLUJO tells its children where its data lives belongs in
`HOST_INSTANCE_VARIABLES`.

The values FLUJO starts with lie in the throwaway's data folder as well. It took them
from the `.env.local` of the checkout, with the keys a person keeps there, and a
choice a check made in Settings was written back into that file. Every script that
starts `launch-next.mjs` adds `...ownStartValues(<its data folder>)` from
`scripts/uncounted-instance.mjs`, which `instanceEnv` does by itself;
`FLUJO_RUNTIME_ENV_DIR` alone does nothing, because the launcher sets it again.
Every Jest test has its start values in its own data folder too (`jest.setup.ts`): one that
opened FLUJO to the network left a `.env.local` in the checkout, and no browser check started there any more.

The same holds for the person: `instanceEnv` gives the throwaway a home folder in
its data folder and drops every variable of Claude Code, Codex and their services,
because it found the ChatGPT and Claude sign-ins of the computer and a check could
have used somebody's plan. `--my-sign-ins` is for a person who wants that.

Enforced by:
- `scripts/flujo-drive.test.mjs`
- `scripts/uncounted-instance.test.mjs`
- `__tests__/settings/runtimeEnvironment.test.ts`
