# A FLUJO that a script starts does not count as a daily user

FLUJO sends one anonymous signal a day once somebody opens its page
(`docs/telemetry-collector.md`). `flujo-drive` and most other scripts that start
a throwaway FLUJO left it on, so checks by agents and GitHub were counted as
people.

A script adds `...UNCOUNTED_INSTANCE` from `scripts/uncounted-instance.mjs` to
the environment of the FLUJO it starts, and `...UNCOUNTED_CONTAINER` to
`docker run`. Scripts that start
`scripts/persona-browser-acceptance/next-process.cjs` need nothing: it switches
the signal off itself. The same variables keep a throwaway FLUJO from looking for
newer versions (`NO_UPDATE_NOTIFIER`). A workflow or a PowerShell script sets
`FLUJO_TELEMETRY_URL` itself.

Enforced by:
- `scripts/uncounted-instance.test.mjs`
