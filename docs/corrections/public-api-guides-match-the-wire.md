# Public API guides match the working wire contract

The in-app API page and outside-program guides must describe the model ids, streaming behavior, request time limits and client settings that the current routes actually use. A guide never claims that a supported stream is buffered first or leaves a public request setting unnamed.

Enforced by:
- `__tests__/frontend/apiReferenceOpenApi.test.ts`
- `__tests__/phase3/onboardingDocs.test.ts`
