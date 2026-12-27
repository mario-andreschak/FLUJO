# A package from a file looks at its name again when it is its turn

Two different files whose packages have the same name were installed at once.
Both found the name free, and the second took the place of the first.

A package from a file waits for the turn of its name and then looks whether the
name is still free. If another one got it meanwhile, this one takes the next
number and waits for the turn of that name.

Enforced by:
- `installFilePackage` in `src/backend/services/packages/installPackage.ts`
- `__tests__/packages/installPackage.test.ts`
