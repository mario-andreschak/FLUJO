# Changes to one package take turns

Two versions of one package were installed at the same time, and its agents, AI
models and apps came from both. A deleted package came back while it was
installed again.

Installing, updating, deleting and bringing back one package never overlap, also
when two FLUJOs share the folder. All of a package comes back in one turn. The
work itself runs once: only the wait for the turn is repeated. A disk without
room for the mark of a turn keeps nobody from deleting a package.

Enforced by:
- `withPackageOperation` in `src/backend/services/packages/packageOperations.ts`
- `restoreDeletedEntity` in `src/backend/services/trash/entityRestore.ts`
- `__tests__/packages/installPackage.test.ts`
- `__tests__/packages/packageOperations.test.ts`
- `__tests__/trash/entityRestore.test.ts`
