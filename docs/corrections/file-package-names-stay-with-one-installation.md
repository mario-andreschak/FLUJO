# A file package keeps one final name for its whole installation

Two different package files with the same given name must never update one
another. A file installation reserves its final name before entering the
package turn. After it acquires that turn it checks the name again, because
another FLUJO may have completed an installation while this one waited. It
moves to the next numbered name before changing any entity.

Enforced by:
- `withReservedFilePackageName` in `src/backend/services/packages/packageFromFile.ts`
- `installFilePackage` in `src/backend/services/packages/installPackage.ts`
- `__tests__/packages/installPackage.test.ts`
