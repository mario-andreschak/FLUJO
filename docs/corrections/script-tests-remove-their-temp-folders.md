# A script test removes the temp folder it makes

Jest runs keep everything in a folder of their own and remove it
(`tests-keep-temp-files-private.md`). The `node --test` files have no such
folder. One of them left five folders in the person's temp folder on every
run, 1,595 on one computer within ten days.

Remove the folder in `t.after()` or `after()`, so a failed test does not keep
it either.

Enforced by:
- `npm run check:repo-hygiene`
- `findKeptTestFolders` in `scripts/check-repo-hygiene.mjs`
