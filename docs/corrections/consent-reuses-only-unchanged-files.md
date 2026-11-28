# A consent check reuses an earlier package read only while every file, folder and path lookup it used is provably unchanged, never by name or path alone

Bundled-server checks walked the whole dependency graph on every launch (3-5 s
each, several per launch). Reuse is allowed, but only through
`stampedInspections` in `src/backend/services/security/stampedInspection.ts`,
which repeats the full stamp before handing back a result.

Enforced by:
- `__tests__/security/stampedInspection.test.ts`
- `__tests__/security/bundledMcpDependencyGraph.test.ts`
- `__tests__/mcp/trustedHostMcp.test.ts`
