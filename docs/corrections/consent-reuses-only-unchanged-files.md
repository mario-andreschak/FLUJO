# A consent check reuses an earlier read of a package or of the program that runs it only while every file, folder and path lookup it used is provably unchanged, never by name or path alone

Bundled-server checks walked the whole dependency graph on every launch (3-5 s
each, several per launch). Reuse is allowed, but only through
`stampedInspections` in `src/backend/services/security/stampedInspection.ts`,
which repeats the full stamp before handing back a result. A file that had only
just changed proves nothing by its times (`src/utils/youngFile.ts`), so its
result is not reused. The same goes for
the Node program, of which 100 MB were read before every use.

Enforced by:
- `__tests__/security/stampedInspection.test.ts`
- `__tests__/security/bundledMcpDependencyGraph.test.ts`
- `__tests__/mcp/trustedHostMcp.test.ts`
