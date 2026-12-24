# To see whether a path contains a link, compare it with `realpath` from `@/utils/realpath`: `fs.promises.realpath` rewrites Windows short names and letter case

Enforced by:
- `flujo/realpath-through-helper`, `flujo/no-sync-fs` message, `__tests__/utils/realpath.test.ts`
