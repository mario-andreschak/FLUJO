# A page is opened where FLUJO answers, not where it usually is

The `flujo` command of the Mac and Linux setup opened port 4200 before the start,
so `flujo --port 4300` showed an error or the page of another program. Every
launcher opens the page with `openPageWhenReady` (`bin/open-page.mjs`), with the
port it really uses. `nextFreePort` looks at every port and only names one FLUJO
may open.

Enforced by:
- `scripts/bootstrap-launcher.test.mjs`
- `scripts/launcher-port.test.mjs`
