# Files are copied only through `src/utils/copyChangingFile.ts`, never with `fs.copyFile`

On Linux, Node's `fs.copyFile` asks for as many bytes as the file had when the
copy began. When another program shortens the file meanwhile, it asks for the
missing bytes forever: the promise never settles, a CPU core stays busy and the
process cannot exit. SQLite empties its `-wal` file when the last program closes
it, so keeping the record of a chat Google had refused could freeze that
Antigravity chat for good. It also froze `test-isolated` on fast machines, which
stopped release 3.50.2. `copyChangingFile` stops at the end of the file.

Enforced by:
- `flujo/no-endless-file-copy`
- `__tests__/utils/copyChangingFile.test.ts`
- `__tests__/model/antigravityCliIntegration.test.ts`
