# An open page is loaded again when another version of FLUJO answers

A page kept the program of the version it was loaded from while the server
already ran another one, so its requests no longer fitted. The live connection
says which build answers, and `answeredBy` loads the page again when it is
another one than before.

Enforced by:
- `__tests__/frontend/services/pageBuild.test.ts`
- `answeredBy` in `src/frontend/services/pageBuild.ts`
