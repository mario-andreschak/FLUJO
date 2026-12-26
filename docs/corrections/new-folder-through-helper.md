# Create a folder with a random name through `newFolder` from `@/utils/newFolder`

On Windows `mkdtemp` is the one file call of Node that fails when the path is
longer than about 248 characters. FLUJO needs such a folder at its start, so with
a long data folder it never opened and never said why.

Enforced by:
- `flujo/new-folder-through-helper`
- `__tests__/storage/newFolder.test.ts` (a data folder of 220 characters, on Windows too)
