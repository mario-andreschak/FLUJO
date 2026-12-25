# An installation belongs to the server, and an app is on again however it ends

The browser window used to switch an app off, download, install, build and switch
it on again, one request at a time. A closed window or a restart left the app off
with half a version (#2114). Now the window only asks. The server writes every
step down (`LastingJobs`, the same as for backups), keeps the version that works
until the new one is installed, and goes on after a restart. An installation is
ended for being stuck only when it neither writes nor uses the processor, never
because it takes long.

Enforced by:
- `__tests__/mcp/appInstallations.test.ts`
- `__tests__/process/programAtWork.test.ts`
- `__tests__/settings/backupsOfAnySize.test.ts`
- `LastingJobs` in `src/backend/services/lastingJobs.ts`
