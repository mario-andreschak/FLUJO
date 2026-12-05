# Heavy Node.js tools, like the development server, get a heap that follows the machine

The development server needs about 4 GB while it compiles FLUJO's pages. Node.js
allows itself only 2 GB on a computer with less than 16 GB of memory, so on an
8 GB laptop (and the 7 GB macOS CI machines) the first `dev` start ran out of
memory (#1441). Give such a tool `scaledHeapMegabytes` or `withScaledHeap` from
`bin/node-heap.mjs` instead of a fixed `--max-old-space-size`; a heap set in
NODE_OPTIONS still wins.

The production build's Next.js worker can also exceed Node's default heap on
supported Windows machines. Pass withScaledHeapEnv from bin/node-heap.mjs to
the build process so the limit follows available machine memory.

`npm run typecheck` needed the same until it moved to TypeScript 7 (#1477). That
compiler is a native program, not Node.js, so Node's heap limit does not apply
to it.

Enforced by:
- `scripts/node-heap.test.mjs` (in `npm run test:checks`)

Verified by:
- `node scripts/contributor-guide.mjs` (the contributor-guide job of `.github/workflows/verify-full.yml` starts the development server and runs the type check on a 7 GB macOS machine)
