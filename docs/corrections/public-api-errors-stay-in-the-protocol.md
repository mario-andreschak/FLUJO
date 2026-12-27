# Public API errors stay in the protocol

A compatibility client cannot use an HTML error page or another protocol's error. Every unknown address under `/v1`, including `/v1` itself, returns a short JSON error. Lock, permission, workspace, and method refusals keep the protocol selected by the address for every exported HTTP method.

Enforced by:
- `__tests__/api/v1Errors.test.ts`
- `src/app/v1/[[...path]]/route.ts`
- `src/app/v1/_errors.ts`
