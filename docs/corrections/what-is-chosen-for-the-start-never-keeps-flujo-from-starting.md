# What is chosen for the start never keeps FLUJO from starting

A mistyped port, a folder on a disk that is gone or a wrong option for Node.js
was saved in Settings, and FLUJO then did not start any more. The person could
not reach the page to correct it. A value is now checked where it is typed and
again by the launcher. What does not work is left out, what worked last counts,
and a line on every page says so until the person has decided. The next start
tries it again. Only what can really stop the start is left out: a value that
limits what FLUJO may reach stays, whatever happened. Only what was set
where FLUJO is started is taken as it is. A new value read at the start belongs
into `FITS` in `src/shared/runtimeEnvironment.ts` when something can be wrong
with it.

Enforced by:
- `scripts/start-values.test.mjs`
- `scripts/keeper.test.mjs` ("a new version gets another try without a chosen value")
- `scripts/bootstrap-launcher.test.mjs`
- `__tests__/frontend/components/StartValues.test.tsx`
