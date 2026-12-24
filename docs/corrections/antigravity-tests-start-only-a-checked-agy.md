# A test or a throwaway FLUJO starts the real agy only from a checked copy, never because `CI` is set

On a developer's computer the agy FLUJO finds is the person's own: running
Google's installer over it updates the agy they use in a terminal, and starting
it on the Google account can use their sign-in. `CI=1` is set on people's own
computers too, so it never counts. The real-agy tests ask
`scripts/agy-test-mode.cjs`: with `FLUJO_TEST_AGY`, and on a GitHub-hosted
runner, they copy a checked agy into the run's own folders and never install;
only `newest-antigravity.yml` installs Google's newest release, on a
GitHub-hosted runner; otherwise they skip.
`node scripts/verify-local.mjs --full --isolated` stops before it starts without
a checked agy. `node scripts/flujo-drive.mjs launch` loads
`scripts/agy-standin-preload.cjs`, which answers the runtime check, refuses
Google's installer and replaces agy on the Google account with stand-ins.

Enforced by:
- `scripts/antigravity-cli-artifact.test.mjs`
- `scripts/agy-standin-preload.test.mjs`
- `scripts/flujo-drive.test.mjs`
