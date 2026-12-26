# A missing sign-in never stops FLUJO

A FLUJO that was opened for other computers without a sign-in refused to start:
every page answered "Internal Server Error", also on its own computer, and no
page could take the choice back. Whatever is missing at a start, FLUJO opens on
its own computer and says on top of the page what it did and what helps.

The launcher decides, because it chooses which computers can reach the server.
In a container it cannot tell its own computer from others, so there FLUJO
stays as it was chosen and answers nobody until somebody can sign in. Settings
save a wider choice only together with a sign-in.

Enforced by:
- `applyExposureRuntimeEnv` in `scripts/exposure-mode.mjs`
- `__tests__/security/exposureLauncher.test.ts`
- `__tests__/security/ownerStartup.test.ts`
- `__tests__/api/networkExposureRoute.test.ts`
