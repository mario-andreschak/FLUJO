# The stand-ins that load isolatedMcp.ts name every module it imports

Some tests start a separate Node process that loads `isolatedMcp.ts` without
Jest and accepts only a fixed list of source files
(`__tests__/mcp/fixtures/sandboxCrashHost.cjs` and the three
isolated-mcp probes in `__tests__/security/fixtures/`). When #1949 added an import
to `isolatedMcp.ts`, the list missed it, the Linux-only
`sandboxShutdownPaths.test.ts` failed with "Unexpected source module", main
turned red and the 3.51.1 release stopped. On Windows that test is skipped, so
`node scripts/test-related.mjs` passed.

`isolatedMcp.test.ts` now starts the stand-in on every platform: a new import
that the lists miss fails there, and the message names the lists to update.

Enforced by:
- `__tests__/security/isolatedMcp.test.ts`
