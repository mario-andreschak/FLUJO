# A file a person gives FLUJO comes in parts (`uploadInParts`, `PUT /api/uploads/{id}`) and is read from the disk, so only free disk space limits its size

FLUJO's request proxy keeps at most `proxyClientMaxBodySize` of one request, so
a larger file in a single request reaches the route cut off. An archive that
blows up is stopped by what it really unpacks to, not by a number of files or
megabytes. Installing it is one of the installations of the server, so it goes
on without the page and after a restart.

Enforced by:
- `__tests__/mcp/bundleInstallation.test.ts`
- `__tests__/frontend/components/AppsPage/waitingBundles.test.ts`
- `__tests__/frontend/components/AppsPage/bundlePage.test.tsx`
