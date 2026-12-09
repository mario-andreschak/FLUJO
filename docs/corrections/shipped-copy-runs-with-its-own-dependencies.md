# A built-in app's workspace copy runs with the dependencies of the FLUJO whose code it holds

Two FLUJO installations can share one data folder, for example a global install
next to `npx flujo-ai@latest`. A newer one updates the built-in apps' workspace
copies; an older one then leaves that newer code in place, but used to link it
to its own, older dependencies, so the app could fail to start (#1574 review).
`dependencyOwner` in `src/backend/services/mcp/shippedWorkspacePackages.ts`
keeps the copy on the newer installation's dependencies while that
installation exists, and hands it back once it is gone.

Enforced by:
- `__tests__/workspace/shippedWorkspacePackages.test.ts`
