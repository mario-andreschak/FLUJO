# A check that walks many pages runs a throwaway FLUJO from the production build, and doctor says when a dev instance has grown too big

Dev mode keeps every page it compiled in memory. On Dec 8, 2026 two throwaway
FLUJOs that walked many pages grew to 8–10 GB each and left a shared 32 GB PC
with 0.5 GB free, twice (#1562). `flujo-drive launch --mode start` runs the
production build instead and reuses it while nothing it is built from changed.
`doctor` shows the instance's memory and says so when it holds more than a
fifth of the machine's memory.

Enforced by:
- `scripts/flujo-drive.test.mjs` (the start mode, reusing or rebuilding the build, the memory of the whole process tree, the note that scales with the machine, warm not needed)
- `launchMode` in `scripts/flujo-drive.mjs`
- `memoryReport` in `scripts/flujo-drive-instance.mjs`
