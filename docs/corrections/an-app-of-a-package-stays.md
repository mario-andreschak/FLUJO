# An app of a package stays and says what it waits for

A person chose the package, so FLUJO never throws one of its apps away. An app whose value
is missing, also one apps share, says "Needs <name>" and starts by itself once it is there
(`valuesAppWaitsFor`, `startWaitingApps`). One that could not be downloaded or installed
stands in the list of apps with the reason and "Try again" (`addUnfinishedApp`). One nothing
could be found out about stands with the package under "Already installed". Only an AI that
tries out apps may take one away again (`worksGate`). What Git writes is never the reason
a person reads for an address that is gone.

Enforced by:
- `__tests__/packages/packageAppsStay.test.ts`
- `__tests__/frontend/agents/agentsPage.test.tsx`
- `__tests__/frontend/components/AppsPage/appsPage.test.tsx`
