# An address never declares its request as optional

`withWorkspaceRoute` always hands a request over, so `request?: Request` is never needed. The production build refuses
it ("Type 'undefined' is not assignable to type 'Request | NextRequest'"), and that build runs only in the full check. The
type of `withWorkspaceRoute` refuses it already in `npm run typecheck`. A test hands a request over too.

Enforced by:
- the type of `withWorkspaceRoute` in `src/app/api/_workspace.ts`, checked by `npm run typecheck`
