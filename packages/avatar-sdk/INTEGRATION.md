# FLUJO integration

FLUJO imports the exact SDK package extracted from the committed archive. The
local directory dependency follows the existing Antigravity CLI packaging pattern
and lets npm extract the parent package before resolving SDK files. Docker stages
and the FLUJO npm package both include the complete directory.

`node scripts/verify-avatar-sdk.mjs` verifies the original archive's pinned SHA-512
and every runtime, declaration and worklet hash. No SDK code is rebuilt here.
`npm run sync:flujo` in flujo-avatar writes this folder and `src/vendor/avatar` from
one release and records it in `src/vendor/avatar/PROVENANCE.json`.

World rendering, Eyes and native voice resolve through the SDK. FLUJO retains
workspace selection, saved conversations, authorization, receipts, API routes,
execution and worklet serving. Optional voice providers remain host controlled.
